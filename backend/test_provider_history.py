"""Constructed provider history, not evidence of live Yahoo availability."""
from datetime import UTC, datetime, timedelta
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import Mock, patch

from backend.provider_history import ProviderHistory, restore_daily_close, months_before, validate
from backend.timeframes import MinuteVersion, derive_timeframe, exchange_sessions

NOW = datetime(2026, 11, 12, 18, tzinfo=UTC)


def fixture_rows(start='2026-05-12'):
    return [dict(date=s.label, open=100+i, high=103+i, low=99+i, close=102+i, volume=1000+i)
            for i, s in enumerate(exchange_sessions('NASDAQ', start, '2026-11-12'))]


class HistoryTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.path = Path(self.temp.name)/'history.json'
        self.download = Mock(return_value=fixture_rows())
        self.history = ProviderHistory(self.path, self.download)
        self.empty = dict(candles=[], coverage=[], symbol='AAPL', as_of=NOW.isoformat())

    def merge(self, frame='1d', now=NOW):
        return self.history.merge(self.empty, self.empty, frame, now)

    def test_alternate_symbol_is_used_for_daily_and_intraday_downloads(self):
        history = ProviderHistory(self.path, symbol='MSFT')
        with patch('backend.provider_history.download_daily', return_value=fixture_rows()) as daily:
            history.merge(self.empty, self.empty, '1d', NOW)
            daily.assert_called_once_with('MSFT')
        minute = dict(timestamp='2026-11-12T14:30:00Z', open=400, high=402, low=399, close=401, volume=10)
        with patch('backend.provider_history.download_intraday', return_value=[minute]) as intraday:
            result = history.merge(self.empty, self.empty, '1m', NOW)
            intraday.assert_called_once_with('1m', None, symbol='MSFT')
            self.assertEqual(result['candles'], [minute])

    def test_missing_daily_close_requires_same_session_regular_close_quote(self):
        from pandas import DataFrame, to_datetime

        # The day after Thanksgiving ends at 1 p.m. Eastern.
        closed = datetime(2026, 11, 27, 18, tzinfo=UTC)
        observation = dict(Open=10., High=12., Low=9., Close=float('nan'), Volume=1100)
        frame = DataFrame([observation], index=to_datetime(['2026-11-27']))
        for stamp, price in ((closed - timedelta(minutes=1), 11), (closed + timedelta(minutes=1), 11),
                             (closed - timedelta(days=1), 11), (closed.replace(tzinfo=None), 11),
                             (closed, 15), (closed, float('nan'))):
            with self.subTest(stamp=stamp, price=price):
                restore_daily_close(frame, dict(regularMarketTime=stamp, regularMarketPrice=price))
                self.assertTrue(frame['Close'].isna().all())
        restore_daily_close(frame, dict(regularMarketTime=closed, regularMarketPrice=11))
        self.assertEqual(frame.iloc[0].to_dict(), dict(observation, Close=11))
        weekend = DataFrame([observation], index=to_datetime(['2026-11-28']))
        restore_daily_close(weekend, dict(regularMarketTime=closed + timedelta(days=1), regularMarketPrice=11))
        self.assertTrue(weekend['Close'].isna().all())

    def test_extended_minutes_are_separate_from_regular_ohlcv(self):
        history = ProviderHistory(self.path, extended_hours=True)
        history.intraday['1h'] = ProviderHistory(self.path.with_suffix('.hour.json'), timeframe='1h')
        regular = dict(timestamp='2026-11-27T17:30:00Z', open=100, high=101, low=99, close=100, volume=800)
        now = datetime(2026, 11, 28, tzinfo=UTC)

        def minute(stamp, price, volume):
            return dict(timestamp=stamp, open=price, high=price, low=price, close=price, volume=volume)

        history.intraday['1h'].downloader = lambda: [regular]
        rows = [minute('2026-11-27T14:29:00Z', 101, 10), minute('2026-11-27T17:59:00Z', 103, 50),
                minute('2026-11-27T18:00:00Z', 110, 0), minute('2026-11-27T18:01:00Z', 108, 50),
                minute('2026-11-27T22:00:00Z', 115, 20)]
        with patch('backend.provider_history.download_extended_minutes', return_value=rows) as download:
            result = history.merge_intraday(self.empty, '1h', now, None)
            download.assert_called_once_with('AAPL')
        pre, regular_bar, post = result['candles']
        self.assertEqual(pre['timestamp'], '2026-11-27T14:00:00Z')
        self.assertEqual(regular_bar, regular)
        self.assertEqual(post, dict(timestamp='2026-11-27T18:00:00Z', open=110, high=110, low=108,
                                    close=108, volume=None))
        self.assertEqual([row.get('session_phase') for row in result['coverage']], ['premarket', None, 'after_hours'])
        self.assertEqual(result['coverage'][0]['interval_end'], '2026-11-27T14:30:00Z')
        self.assertEqual(result['coverage'][1]['interval_end'], '2026-11-27T18:00:00Z')
        self.assertNotEqual(history.extended_minutes.path, history.intraday['1h'].path)
        revision = history.snapshot_revision({'1h'}, now)
        self.assertIsNotNone(revision)
        history.extended_minutes.revision = object()
        self.assertNotEqual(history.snapshot_revision({'1h'}, now), revision)

    def test_daily_sma_uses_closes_before_visible_window_and_excludes_forming_day(self):
        sessions = exchange_sessions('NASDAQ', '2025-10-01', '2026-11-12')
        rows = [dict(date=s.label, open=i, high=i, low=i, close=i, volume=10)
                for i, s in enumerate(sessions, 1)]
        self.download.return_value = rows
        daily = self.merge()
        settings = {'window': 200}
        line = self.history.daily_average(daily, 'sma', settings)
        self.assertEqual([p['timestamp'] for p in line], [c['timestamp'] for c in daily['candles']])
        for candle, point in zip(daily['candles'][:-1], line[:-1]):
            self.assertEqual(point['value'], candle['close'] - 99.5)
        self.assertIsNone(line[-1]['value'])

        # Newly listed stock: all downloaded sessions are chartable, and the
        # 200-day line must begin on the 200th close rather than at the IPO.
        extended = self.history.merge(self.empty, self.empty, '1d', NOW, extended=True)
        points = self.history.daily_average(extended, 'sma', settings)
        self.assertEqual(len(points), len(rows))
        self.assertTrue(all(point['value'] is None for point in points[:199]))
        self.assertEqual(points[199]['value'], 100.5)
        self.assertIsNone(points[-1]['value'])

    def test_daily_studies_prepare_once_per_completion_rule(self):
        self.download.return_value = fixture_rows('2025-10-01')
        daily = self.merge()
        # Expose an ended, unconfirmed close that differs from the stored daily bar.
        daily['coverage'][-2]['complete'] = False
        original = daily['candles'][-2]['close']
        daily['candles'][-2]['close'] = original + 1000
        average = self.history.daily_averages(daily)
        with patch('backend.provider_history.sorted', wraps=sorted, create=True) as sort:
            self.assertEqual(average('sma', {'window': 1})[-2]['value'], original + 1000)
            self.assertEqual(average('ema', {'window': 1})[-2]['value'], original + 1000)
            self.assertEqual(sort.call_count, 1)
            self.assertEqual(average('sma', {'window': 200})[-2]['value'], original - 99.5)
            self.assertIsNone(average('sma', {'window': 200})[-1]['value'])
            self.assertEqual(sort.call_count, 2)

    def test_ranges_weekly_ohlcv_dst_and_shared_cache(self):
        daily, weekly = self.merge(), self.merge('1w')
        self.assertEqual(daily['candles'][0]['timestamp'], '2026-08-12T13:30:00Z')
        self.assertEqual(daily['candles'][-1]['timestamp'], '2026-11-12T14:30:00Z')
        self.assertTrue(60 <= len(daily['candles']) <= 67)
        self.assertTrue(13 <= len(weekly['candles']) <= 15)
        self.assertFalse(weekly['coverage'][0]['complete'])  # truncated first week
        self.assertFalse(weekly['coverage'][-1]['complete']) # forming last week
        week = next(c for c in weekly['candles'] if c['timestamp'] == '2026-11-02T14:30:00Z')
        rows = [r for r in fixture_rows() if '2026-11-02' <= r['date'] <= '2026-11-06']
        self.assertEqual(week['open'], rows[0]['open'])
        self.assertEqual(week['close'], rows[-1]['close'])
        self.assertEqual(week['high'], max(r['high'] for r in rows))
        self.assertEqual(week['volume'], sum(r['volume'] for r in rows))
        self.download.assert_called_once()
        cached = ProviderHistory(self.path, Mock(side_effect=AssertionError('No second download')))
        self.assertEqual(cached.merge(self.empty, self.empty, '1d', NOW)['candles'], daily['candles'])
        self.assertFalse(daily['coverage'][-1]['complete'])
        self.assertTrue(daily['coverage'][-2]['complete'])

    def test_deep_observations_survive_download_horizon_and_partial_period_join(self):
        minutes = []
        for day, price in [('2026-07-27', 801), ('2026-08-10', 901)]:
            stamp = day + 'T13:30:00Z'
            candle = dict(timestamp=stamp, open=price, high=price, low=price, close=price, volume=70)
            minutes.append(MinuteVersion(candle, datetime.fromisoformat(stamp)))
        def observed(frame):
            view = derive_timeframe(minutes, frame, as_of=NOW)
            for status in view['coverage']:
                status['volume_provenance'] = 'yahoo_quote_counter'
            return view
        # The native one-minute provider has nothing from July.
        current = dict(timestamp='2026-11-12T14:30:00Z', open=104, high=104, low=104, close=104, volume=8)
        self.history.intraday['1m'] = ProviderHistory(self.path.with_name('1m.json'), lambda: [current], timeframe='1m')
        daily = observed('1d')
        for frame in ('1m', '1d', '1w'):
            with self.subTest(frame=frame):
                raw = observed(frame)
                merged = self.history.merge(raw, daily, frame, NOW)
                self.assertEqual(merged['candles'][0], raw['candles'][0])
                self.assertEqual(merged['coverage'][0], raw['coverage'][0])
                stamps = [c['timestamp'] for c in merged['candles']]
                self.assertEqual(stamps, sorted(set(stamps)))
                if frame == '1w':
                    # The download starts Aug 12. Aug 10 supplies the opening
                    # price and unknown volume for the period spanning the join.
                    overlap = next(c for c in merged['candles'] if c['timestamp'].startswith('2026-08'))
                    self.assertEqual((overlap['open'], overlap['volume']), (901, None))
                    coverage = next(s for s in merged['coverage'] if s['timestamp'] == overlap['timestamp'])
                    self.assertIn('volume sources', coverage['volume_scope'])

    def test_failure_retains_cache_retries_and_reports_unavailable(self):
        self.merge()
        stored = self.path.read_text()
        self.history.next_attempt = 0
        self.download.side_effect = TimeoutError()
        result = self.merge(now=NOW + timedelta(minutes=6))
        self.assertEqual(result['historical']['status'], 'cached')
        self.assertEqual(self.path.read_text(), stored)
        self.merge(now=NOW + timedelta(minutes=7))
        self.assertEqual(self.download.call_count, 2)
        missing = ProviderHistory(self.path.with_name('missing.json'), Mock(side_effect=TimeoutError()))
        self.assertEqual(missing.merge(self.empty, self.empty, '1w', NOW)['historical']['status'], 'unavailable')
        self.history.next_attempt = 0
        self.download.side_effect = None
        self.assertEqual(self.merge(now=NOW + timedelta(minutes=8))['historical']['status'], 'ready')

    def test_live_revision_retains_provider_open_and_does_not_duplicate_day(self):
        self.merge()
        daily = self.merge()
        candle = dict(daily['candles'][-1], open=230, high=999, low=98, close=998, volume=None)
        observed = dict(candles=[candle], coverage=[daily['coverage'][-1]])
        result = self.history.merge(self.empty, observed, '1d', NOW + timedelta(seconds=10), NOW + timedelta(seconds=5))
        revised = result['candles'][-1]
        self.assertEqual(revised['open'], daily['candles'][-1]['open'])
        self.assertEqual(revised['close'], 998)
        self.assertEqual(revised['high'], 999)
        self.assertIsNone(revised['volume'])
        self.assertEqual(len(result['candles']), len(daily['candles']))

    def test_ambiguous_downloaded_zero_survives_in_file_only(self):
        current = dict(timestamp='2026-11-12T14:30:00Z', open=10, high=11, low=10, close=11, volume=0)
        cache = ProviderHistory(self.path.with_name('minute.json'), lambda: [current], timeframe='1m')
        self.history.intraday['1m'] = cache
        for restart in (False, True):
            if restart:
                self.history.intraday['1m'] = ProviderHistory(cache.path, timeframe='1m')
            result = self.merge('1m')
            self.assertIsNone(result['candles'][-1]['volume'])
            self.assertFalse(result['coverage'][-1]['volume_known'])
            self.assertEqual(json.loads(cache.path.read_text())['rows'][0]['volume'], 0)
        self.download.return_value = [dict(fixture_rows()[-1], volume=0)]
        result = self.merge('1d')
        self.assertIsNone(result['candles'][-1]['volume'])
        self.assertFalse(result['coverage'][-1]['volume_known'])

    def test_background_recent_window_visible_while_older_download_is_blocked(self):
        from threading import Event
        older_pending, release = Event(), Event()
        latest = dict(timestamp='2026-11-12T14:30:00Z', open=10, high=11, low=10, close=11, volume=3)
        prior = dict(latest, timestamp='2026-11-03T14:30:00Z')

        def download(frame, *, symbol, publish_recent):
            publish_recent([latest])
            older_pending.set()
            if not release.wait(5):
                raise TimeoutError()
            return [prior, latest]

        cache = ProviderHistory(self.path.with_name('minute.json'), timeframe='1m', background=True)
        self.history.intraday['1m'] = cache
        with patch('backend.provider_history.download_intraday', download):
            cache.refresh(NOW)
            try:
                self.assertTrue(older_pending.wait(3))
                partial = self.merge('1m')
                self.assertEqual(partial['candles'], [latest])
                self.assertEqual(partial['historical']['status'], 'partial')
                self.assertFalse(cache.path.exists())
                # A rapid return after eviction must not start a second publisher
                # for this path. Saturated background work has no pending queue.
                other = ProviderHistory(cache.path, timeframe='1m', background=True)
                other.refresh(NOW)
                self.assertIsNone(other.worker)
                with patch('backend.provider_history.MAX_BACKGROUND_DOWNLOADS', 1):
                    busy = ProviderHistory(self.path.with_name('another.json'), background=True)
                    busy.refresh(NOW)
                    self.assertIsNone(busy.worker)
            finally:
                release.set()
                cache.worker.join(5)
            self.assertEqual(self.merge('1m')['candles'], [prior, latest])

    def test_invalid_download_cannot_replace_good_cache(self):
        self.merge()
        self.history.next_attempt = 0
        self.download.return_value = [dict(fixture_rows()[-1], close=float('nan'))]
        self.assertEqual(self.merge(now=NOW + timedelta(minutes=6))['historical']['status'], 'cached')
        self.assertTrue(json.loads(self.path.read_text())['rows'])
        self.assertEqual(months_before(NOW.date().replace(month=5, day=31), 3).isoformat(), '2026-02-28')
        with self.assertRaises(ValueError):
            validate([])

    def test_intraday_live_volume_uses_observed_delta_without_adding_provider_volume(self):
        stamp = '2026-11-12T17:59:00Z'
        cached = dict(timestamp=stamp, open=100, high=103, low=99, close=101, volume=20)
        cache = ProviderHistory(self.path.with_name('minute.json'), Mock(return_value=[cached]), timeframe='1m')
        fetched = NOW - timedelta(seconds=30)
        cache.refresh(fetched)
        self.history.intraday['1m'] = cache
        candle = dict(cached, close=102, volume=12)
        status = dict(interval_end='2026-11-12T18:00:00Z', volume_scope='Observed cumulative-volume change')
        observed = dict(candles=[candle], coverage=[status])
        result = self.history.merge_intraday(observed, '1m', NOW, NOW - timedelta(seconds=5))
        self.assertEqual(result['candles'][-1]['volume'], 12)  # never 20 + 12
        self.assertEqual(result['coverage'][-1]['volume_provenance'], 'yahoo_quote_counter')
        self.assertTrue(result['coverage'][-1]['volume_known'])
        candle['volume'] = None
        result = self.history.merge_intraday(observed, '1m', NOW, NOW - timedelta(seconds=5))
        self.assertIsNone(result['candles'][-1]['volume'])
        self.assertFalse(result['coverage'][-1]['volume_known'])
        # Without a newer quote, the provider's own bar volume remains unchanged.
        result = self.history.merge_intraday(observed, '1m', NOW, fetched)
        self.assertEqual(result['candles'][-1]['volume'], 20)


if __name__ == '__main__':
    unittest.main()
