"""Regression cases for uncertainty, dated binding and direction at the chart cutoff."""
from datetime import date, datetime, timedelta
from types import SimpleNamespace
import unittest

from backend.weekly_comparisons import compare_weeks, completed_through, mentions, volume_window, missing_volume_answer
from backend.weekly_image import weekly_image_reading
from backend.command_chart_image import render_chart
from base64 import b64decode


class WeeklyComparisonTests(unittest.TestCase):
    def setUp(self):
        friday = date(2026, 10, 23)
        self.rows = [dict(time=(friday-timedelta(weeks=13-i)).isoformat(), high=75, low=70, close=72,
                          volume=100, volume_source='daily') for i in range(14)]
        self.first, self.end = friday-timedelta(weeks=1), friday
        self.rows[-2].update(high=79, low=71, close=78, volume=260)
        self.rows[-1].update(high=78, low=74.9, close=76.5, volume=60)

    def retest(self):
        return compare_weeks('long_retest', self.first, self.end, self.end, self.rows)

    def test_pivot_and_prior_week_low_are_distinct(self):
        check = self.retest()
        self.assertEqual((check['verdict'],check['pivot'],check['breakout_extreme'],check['retest_extreme']),
                         ('held',75,71,74.9))
        self.assertIn('below the pivot and above the original', check['text'])
        self.rows[-1]['volume'] = 245
        self.assertIn('does not establish a quiet retest', self.retest()['text'])
        self.rows[-1]['close'] = 74.95
        self.assertEqual(self.retest()['verdict'], 'lost')

    def test_missing_or_mixed_volume_leaves_price_verdict_intact(self):
        self.rows[-1]['volume_source'] = 'received-counter'
        self.assertIn('Comparable volume',self.retest()['text'])
        self.rows[-2]['volume'] = None
        self.assertEqual(self.retest()['verdict'],'held')
        self.rows[-2]['close'] = 74
        self.assertEqual(self.retest()['verdict'],'no_break')

    def test_no_touch_prior_failure_or_gap(self):
        self.rows[-1]['low'] = 75.4
        self.assertEqual(self.retest()['verdict'],'untested')
        self.rows[-1]['close'] = 74
        self.rows.append(dict(self.rows[-1], time='2026-10-30', close=76, low=74))
        self.end += timedelta(weeks=1)
        self.assertEqual(self.retest()['verdict'],'earlier_failure')
        del self.rows[3]
        self.assertEqual(self.retest()['status'],'unavailable')

    def test_both_wave_directions_equal_origin_and_incomplete(self):
        origin = date.fromisoformat(self.rows[-4]['time'])
        turn = date.fromisoformat(self.rows[-2]['time'])
        for kind, field, values in [('bullish_wave','low',[70.01,70,69.99]),
                                    ('bearish_wave','high',[74.99,75,75.01])]:
            for value, expected in zip(values,['origin_held','invalid','invalid']):
                self.rows[-1][field] = value
                result = compare_weeks(kind,origin,turn,self.end,self.rows)
                self.assertEqual(result['verdict'],expected)
        self.rows[-1]['complete'] = False
        self.assertEqual(compare_weeks('bearish_wave',origin,turn,self.end,self.rows)['status'],'unavailable')

    def test_thursday_holiday_week_and_no_future_friday(self):
        friday = date(2026,10,23)
        self.assertEqual(completed_through(friday,datetime.fromisoformat('2026-10-23T12:00:00-04:00')),
                         date(2026,10,16))
        self.assertEqual(completed_through(date(2026,4,3),datetime.fromisoformat('2026-04-03T17:00:00-04:00')),
                         date(2026,4,2))
        self.assertTrue(mentions(date(2025,12,26),'December 26 low',date(2026,1,10)))
        self.assertFalse(mentions(date(2024,12,26),'December 26 low',date(2026,1,10)))

    def test_missing_window_excludes_the_fifth_preceding_week(self):
        for row in self.rows[-4:]:
            row['volume'] = None
        window = volume_window(self.rows)
        self.assertEqual([r['shares'] for r in window], [100, None, None, None, None])
        tool = dict(name='inspect_chart', result=dict(status='ok', ticker='DEMO', close=76.5, weekly_volume_window=window))
        answer = missing_volume_answer('Does the latest four-week volume comparison confirm the breakout?', [tool])
        self.assertIn(self.rows[-5]['time'], answer)
        self.assertNotIn(self.rows[-6]['time'], answer)
        self.assertIsNone(volume_window(self.rows[:-2]+self.rows[-1:]))

    def test_four_week_only_buildup_is_visible_in_weekly_pixels(self):
        bars = [dict(row, open=row['close']-.25) for row in self.rows]
        for bar, volume in zip(bars[-5:], (350, 200, 200, 200, 260), strict=True):
            bar['volume'] = volume
        bars[-1].update(open=78, high=81, low=76, close=80)
        cap = SimpleNamespace(interval='1w', ticker='DEMO', visible_candles=14)
        def reading():
            raw = b64decode(render_chart('DEMO','1w',bars,[]).split(',')[1])
            return weekly_image_reading(raw, cap)
        self.assertIn('prior four-week mean', reading())
        bars[-1]['volume'] = 200
        self.assertIn('unconfirmed', reading())

    def test_raster_requires_matching_header_and_resolves_volume_border_conservatively(self):
        bars = [dict(row,open=row['close']-.25) for row in self.rows]
        bars[-1].update(high=81, low=76, close=80, volume=2*140)
        raw = b64decode(render_chart('DEMO','1w',bars,[]).split(',')[1])
        cap = SimpleNamespace(interval='1w',ticker='DEMO',visible_candles=14)
        self.assertIn('unconfirmed',weekly_image_reading(raw,cap))
        cap.ticker = 'ELSE'
        self.assertIsNone(weekly_image_reading(raw,cap))
        cap.ticker,cap.interval = 'DEMO','1d'
        self.assertIsNone(weekly_image_reading(raw,cap))
