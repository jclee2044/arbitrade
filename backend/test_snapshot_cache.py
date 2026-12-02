"""Production live-snapshot reuse must preserve the receipt and settings visible to a reader."""
import asyncio
from datetime import UTC, datetime, timedelta
from pathlib import Path
from tempfile import TemporaryDirectory
from threading import Event
import unittest
from unittest.mock import patch

from backend import main
from backend.history import history_response
from backend.indicator_store import IndicatorStore
from backend.live import LiveFeed
from backend.observations import ObservationStore
from backend.provider_history import ProviderHistory
from backend.snapshot_cache import SnapshotCache


class SnapshotTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        self.directory = Path(self.enterContext(TemporaryDirectory()))
        self.feed = LiveFeed(self.directory / 'market.db')
        self.store = self.enterContext(ObservationStore(self.feed.database))
        self.settings = IndicatorStore(self.directory / 'studies.db')
        self.enterContext(patch.object(main.app.state, 'indicator_store', self.settings, create=True))
        self.enterContext(patch.object(main.app.state, 'chart_snapshots', SnapshotCache(), create=True))
        self.start = self.now = datetime(2026, 11, 10, 15, tzinfo=UTC)
        test = self

        class Clock(datetime):
            @classmethod
            def now(cls, tz=None):
                return test.now.astimezone(tz)

        for module in ('backend.live', 'backend.history'):
            self.enterContext(patch(module + '.datetime', Clock))
        self.builds = 0

    def accept(self, offset, price, volume):
        source = self.start + timedelta(seconds=offset)
        self.feed.accept(dict(id='AAPL', time=int(source.timestamp() * 1000),
                              price=price, day_volume=volume), self.store)

    def build(self, feed, settings, source):
        self.builds += 1
        return main.named_indicators(source('1m'), feed.symbol, '1m', settings=settings)

    async def snapshot(self, feed=None, build=None):
        feed = feed or self.feed
        key = (feed.symbol, '1m', False, 20, 50, False)
        return await main.shared_snapshot(feed, key, build or (lambda settings, source: self.build(feed, settings, source)))

    def assert_reference(self, actual):
        reference = history_response(actual['symbol'], '1m', source='observations', calendar='NASDAQ',
                                     database=self.feed.database, as_of=self.now)
        reference = main.named_indicators(reference, actual['symbol'], '1m')
        for key in ('as_of', 'candles', 'coverage', 'moving_averages', 'indicators', 'presets'):
            self.assertEqual(actual[key], reference[key], key)

    async def test_concurrent_readers_retry_durable_tie_during_build(self):
        self.accept(-61, 99, 900)
        self.accept(-2, 100, 1000)
        ready, resume = asyncio.Event(), Event()
        loop = asyncio.get_running_loop()

        def build(settings, source):
            candidate = self.build(self.feed, settings, source)
            if self.builds == 1:
                loop.call_soon_threadsafe(ready.set)
                if not resume.wait(5):
                    raise TimeoutError('Writer did not release the snapshot build')
            return candidate

        readers = [asyncio.create_task(self.snapshot(build=build)) for _ in range(2)]
        try:
            await asyncio.wait_for(ready.wait(), timeout=5)
            self.accept(-2, 104, 1030)
        finally:
            resume.set()
        first, second = await asyncio.gather(*readers)
        for view in (first, second, await self.snapshot()):
            self.assert_reference(view)
            self.assertEqual(view['candles'][-1]['volume'], 130)
            self.assertEqual(view['candles'][-1]['close'], 104)
            self.assertEqual(view['feed']['recording']['receipt_id'], 3)
        self.assertEqual(self.builds, 2)

    async def test_compact_tokens_require_the_exact_build_and_page_bounds(self):
        self.accept(-1, 100, 900)
        view = await self.snapshot()
        cache = main.app.state.chart_snapshots
        address = self.feed.database.resolve(), ('AAPL', '1m', False, 20, 50, False)
        built = view['indicators']
        for n in range(13):
            cache.page_token(address, built, (n, 'first'), str(n))
        self.assertIsNone(cache.page_token(address, built, (0, 'first')))
        self.assertIsNone(cache.page_token(address, built, (1, 'different')))
        self.assertEqual(cache.page_token(address, built, (1, 'first')), '1')
        self.assertEqual(len(cache.completed[address].page_tokens), 12)
        self.accept(0, 105, 901)
        changed = await self.snapshot()
        self.assertIsNone(cache.page_token(address, changed['indicators'], (1, 'first')))
        self.assertIsNone(cache.page_token(address, built, (1, 'first'), 'stale'))
        self.assertEqual(cache.completed[address].page_tokens, {})

    async def test_same_minute_activation_quiet_boundary_and_outage(self):
        self.accept(0, 100, 1000)
        # This observation was received early but its future source time restricts visibility.
        source = self.start + timedelta(seconds=20)
        self.store.record(dict(id='AAPL', price=105, day_volume=1005), self.now, source_time_utc=source.isoformat())
        for offset, expected in ((1, 100), (19, 100), (20, 105), (50, 105), (60, 105)):
            self.now = self.start + timedelta(seconds=offset)
            view = await self.snapshot()
            self.assert_reference(view)
            self.assertEqual(view['candles'][-1]['close'], expected)
            self.assertEqual(view['coverage'][-1]['ended'], offset == 60)
            self.assertEqual(view['feed']['status'], 'stale' if offset > 30 else 'live')
        self.feed.status = 'disconnected'
        self.assertEqual((await self.snapshot())['feed']['status'], 'disconnected')

    async def test_saved_study_change_reuses_no_stale_indicator_rows(self):
        self.accept(-121, 80, 100)
        self.accept(-61, 90, 110)
        self.accept(-1, 100, 120)
        study = self.settings.create('AAPL', '1m', 'fast SMA', 'sma', {'window': 2})
        before = await self.snapshot()
        self.assertEqual(before['indicators'][0]['rows'][-1]['value'], 95)
        self.settings.update_settings(study['id'], {'window': 3})
        after = await self.snapshot()
        self.assert_reference(after)
        self.assertEqual(after['indicators'][0]['rows'][-1]['value'], 90)
        self.settings.set_preset('AAPL', '1m', 'ema', 30, False)
        self.assert_reference(await self.snapshot())

    async def read_after_change_during_build(self, change):
        ready, resume = asyncio.Event(), Event()
        loop = asyncio.get_running_loop()
        initial_builds = self.builds

        def build(settings, source):
            result = self.build(self.feed, settings, source)
            if self.builds == initial_builds + 1:
                loop.call_soon_threadsafe(ready.set)
                if not resume.wait(5):
                    raise TimeoutError('Writer did not release the snapshot build')
            return result

        first = asyncio.create_task(self.snapshot(build=build))
        try:
            await asyncio.wait_for(ready.wait(), timeout=5)
            change()
            second = asyncio.create_task(self.snapshot(build=build))
            await asyncio.sleep(0)  # Let the later request join while the first is held.
        finally:
            resume.set()
        _, result = await asyncio.gather(first, second)
        return result

    async def test_reader_after_setting_commit_cannot_join_superseded_build(self):
        self.accept(-121, 80, 100)
        self.accept(-61, 90, 110)
        self.accept(-1, 100, 120)
        study = self.settings.create('AAPL', '1m', 'fast SMA', 'sma', {'window': 2})
        result = await self.read_after_change_during_build(
            lambda: self.settings.update_settings(study['id'], {'window': 3}))
        self.assert_reference(result)

    async def test_provider_refresh_overrides_warm_observed_view(self):
        bar = dict(timestamp='2026-11-10T14:55:00Z', open=100, high=102, low=99, close=101, volume=200)
        root = ProviderHistory(self.directory / 'daily.json')
        provider = ProviderHistory(self.directory / 'minute.json', lambda: [dict(bar)], timeframe='1m')
        root.intraday['1m'] = provider
        self.feed.history = root
        provider.refresh(self.now - timedelta(minutes=6))
        def finish_refresh():
            # A provider worker finishes its normal refresh without a new receipt.
            bar.update(close=102, volume=300)
            provider.next_attempt = 0
            provider.refresh(self.now)
        after = await self.read_after_change_during_build(finish_refresh)
        self.assertEqual(after['candles'], [bar])
        self.assertEqual(after['coverage'][0]['provenance'], 'yahoo_intraday')
        self.assertEqual((await self.snapshot())['candles'], [bar])

    async def test_finished_snapshots_are_bounded_under_ticker_churn(self):
        for index in range(17):
            feed = LiveFeed(self.feed.database, symbol=f'TEST{index}')
            view = await self.snapshot(feed)
            self.assertEqual(view['symbol'], feed.symbol)
            self.assertEqual(view['candles'], [])
        cache = main.app.state.chart_snapshots.completed
        self.assertTrue(0 < len(cache) <= 12)

    async def test_aggregate_row_budget_evicts_and_bypasses_large_results(self):
        self.accept(-1, 100, 100)
        # One 1m candle carries three default study rows plus its other data.
        with patch('backend.snapshot_cache.MAX_SNAPSHOT_ROWS', 9):
            await self.snapshot()
            second = LiveFeed(self.feed.database, symbol='OTHER')
            self.store.record(dict(id='OTHER', price=222), self.now, source_time_utc=self.now.isoformat())
            await self.snapshot(second)
            cache = main.app.state.chart_snapshots.completed
            self.assertEqual([address[1][0] for address in cache], ['OTHER'])
            self.accept(0, 110, 110)
            self.assertEqual(len((await self.snapshot())['candles']), 2)
            self.assertEqual([address[1][0] for address in cache], ['OTHER'])
