"""Live minute reuse and the receipt-only history reference must agree at each cutoff."""
from datetime import UTC, datetime, timedelta
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

from backend import history
from backend.live import LiveFeed
from backend.observations import ObservationStore


class LiveMinuteTests(unittest.TestCase):
    def setUp(self):
        directory = TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.database = Path(directory.name) / 'market.sqlite3'
        self.store = ObservationStore(self.database)
        self.addCleanup(self.store.close)
        self.start = datetime(2026, 11, 10, 15, tzinfo=UTC)
        self.feed = LiveFeed(self.database)

    def add(self, seconds, received, price, total, supersedes=None):
        stamp = self.start + timedelta(seconds=seconds)
        return self.store.record(dict(id='AAPL', time=str(stamp), price=price, day_volume=total),
                                 self.start + timedelta(seconds=received),
                                 source_time_utc=stamp.isoformat(), supersedes_id=supersedes)

    def snapshot(self, seconds, frame='1m', feed=None):
        now = self.start + timedelta(seconds=seconds)
        with patch('backend.history.datetime') as clock:
            clock.now.return_value = now
            return (feed or self.feed).snapshot(frame)

    def assert_reference(self, snapshot, seconds):
        ref = history.history_response(source='observations', timeframe=snapshot['interval'],
                                       database=self.database, as_of=self.start + timedelta(seconds=seconds))
        for key in ('candles', 'coverage', 'moving_averages', 'unbucketed_observation_ids', 'as_of'):
            self.assertEqual(snapshot[key], ref[key], key)

    def test_future_source_or_receipt_invalidate_without_another_write(self):
        self.add(-1, -1, 100, 1000)
        self.add(4, 7, 101, 1010)
        self.add(11, 8, 102, 1020)
        for seconds, close in [(1, 100), (6, 100), (7, 101), (10, 101), (11, 102), (5, 100)]:
            view = self.snapshot(seconds)
            self.assertEqual(view['candles'][-1]['close'], close)
            self.assert_reference(view, seconds)

    def test_reuse_across_frames_and_feed_instances_with_quiet_completion(self):
        self.add(3, 3, 101, 1010)
        with patch.object(history, 'form_candles', wraps=history.form_candles) as build:
            before = self.snapshot(59)
            after = self.snapshot(60)
            daily = self.snapshot(61, '1d', LiveFeed(self.database))
            self.assertEqual(build.call_count, 1)
        self.assertFalse(before['coverage'][-1]['ended'])
        self.assertTrue(after['coverage'][-1]['ended'])
        self.assert_reference(before, 59)
        self.assert_reference(after, 60)
        self.assert_reference(daily, 61)

    def test_commit_racing_receipt_lookup_and_late_explicit_correction(self):
        first = self.add(-1, -1, 100, 1000)
        self.add(4, 4, 101, 1010)
        build = history.form_candles
        def interleave(*args, **kwargs):
            self.add(-1, 9, 99, 998, supersedes=first['observation_id'])
            return build(*args, **kwargs)
        with patch.object(history, 'form_candles', side_effect=interleave):
            before = self.snapshot(15)
        self.assertEqual(before['candles'][-1]['volume'], 10)
        self.assertIsNone(history.live_minutes_revision(self.database, 'AAPL', self.start + timedelta(seconds=15)))
        after = self.snapshot(15)
        self.assertEqual(after['candles'][-1]['volume'], 12)
        self.assert_reference(after, 15)
        self.assertGreater(history.live_receipt_revision(self.database)[-1], first['receipt_id'])

    def test_bounded_eviction_and_symbol_isolation(self):
        self.add(0, 0, 100, 1000)
        self.snapshot(1)
        for index in range(12):
            other = LiveFeed(self.database, symbol=f'TEST{index}')
            self.assertEqual(self.snapshot(1, feed=other)['candles'], [])
        self.assertLessEqual(history._minute_cache.cache_info().currsize, 8)
        self.assertIsNone(history.live_minutes_revision(self.database, 'AAPL', self.start + timedelta(seconds=1)))
        self.assert_reference(self.snapshot(1), 1)

    def test_matrix_build_pins_receipt_and_clock_across_intervals(self):
        self.add(0, 0, 100, 1000)
        with history.pin_live_minutes():
            initial = self.snapshot(1)
            self.add(4, 4, 105, 1010)
            daily = self.snapshot(8, '1d')
            self.assertEqual(daily['candles'][-1]['close'], 100)
            self.assertEqual(daily['as_of'], initial['as_of'])
            self.assert_reference(daily, 1)
        next_view = self.snapshot(8, '1d')
        self.assertEqual(next_view['candles'][-1]['close'], 105)
        self.assert_reference(next_view, 8)

    def test_prebuild_receipt_is_stable_if_market_changes_before_first_read(self):
        self.add(0, 0, 100, 1000)
        revision = history.live_receipt_revision(self.database)
        self.add(4, 4, 105, 1010)
        now = self.start + timedelta(seconds=9)
        with history.pin_live_minutes(revision, now):
            daily = self.snapshot(12, '1d')
            self.assertEqual(daily['as_of'], '2026-11-10T15:00:09Z')
            self.assertEqual(daily['candles'][-1]['close'], 100)
        self.assert_reference(self.snapshot(12), 12)

    def test_oversize_series_is_returned_without_longterm_retention(self):
        self.add(0, 0, 100, 1000)
        self.add(65, 65, 101, 1010)
        with patch('backend.history.MAX_CACHED_MINUTES', 1):
            view = self.snapshot(66)
            self.assertEqual(len(view['candles']), 2)
            self.assertIsNone(history.live_minutes_revision(self.database, 'AAPL'))
