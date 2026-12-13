from datetime import date, timedelta
from unittest import TestCase

from backend.market_analysis_guidance import directional_wait_reason
from backend.market_structure import weekly_setups


def bar(day, close, *, low=None, high=None, volume=100):
    return dict(date=day.isoformat(), close=close, low=low if low is not None else close - .5,
                high=high if high is not None else close + .5, volume=volume)


def breakout(history):
    start = date(2026, 1, 2)
    weeks = [bar(start + timedelta(weeks=index), price) for index, price in enumerate(history)]
    day = date.fromisoformat(weeks[-1]['date']) + timedelta(weeks=1)
    weeks.append(bar(day, max(row['high'] for row in weeks[-12:]) + 2, volume=250))
    return weeks, day


class MarketStructureTests(TestCase):
    def test_continuation_pivot_retains_daily_retest_and_failed_close(self):
        weeks, day = breakout([80 + i * .34 for i in range(38)] + [93, 92.6, 93.3, 92.9])
        expected_pivot = 93.8
        daily = [bar(day + timedelta(days=offset), weeks[-1]['close']) for offset in (-3, -2, -1, 0)]
        first = weekly_setups(weeks, daily, {'price': 103})['long']
        self.assertEqual((first['family'], first['status'], first['entry']), ('continuation', 'confirmed', 'extended'))
        self.assertEqual(first['pivot'], expected_pivot)
        self.assertEqual(first['invalidation'], 92.1)
        self.assertEqual(first['invalidation_basis'], 'weekly_swing')
        intraday = weekly_setups(weeks, daily, {'price': 93})['long']
        self.assertEqual((intraday['status'], intraday['entry']), ('confirmed', 'across_pivot'))
        daily.append(bar(day + timedelta(days=3), 94, low=93.7, volume=70))
        retest = weekly_setups(weeks, daily, {'price': 95})['long']
        self.assertEqual(retest['status'], 'retested')
        self.assertEqual(retest['retest_relative_volume'], .7)
        self.assertAlmostEqual(retest['risk_per_share'], 2.9)
        partial = weekly_setups(weeks, daily, {'price': 95}, (day + timedelta(days=4)).isoformat())['long']
        self.assertEqual(partial['status'], 'retested')
        self.assertEqual(partial['followup_as_of'], daily[-1]['date'])
        self.assertFalse(partial['followup_complete'])
        self.assertEqual(directional_wait_reason('long', dict(weekly_screen=dict(status='candidate', breakout_level=expected_pivot),
            cutoff_quote={'price': 95}, weekly_setups={'long': partial})), 'tracked_followup_incomplete')
        daily.append(bar(day + timedelta(days=4), 93))
        weekly_recovery = bar(day + timedelta(weeks=1), 96.5)
        daily.append(weekly_recovery)
        failed = weekly_setups(weeks + [weekly_recovery], daily, {'price': 96})['long']
        self.assertEqual((failed['status'], failed['pivot'], failed['status_on']),
                         ('failed', expected_pivot, (day + timedelta(days=4)).isoformat()))
        self.assertEqual(directional_wait_reason('long', dict(weekly_screen=dict(status='candidate'),
            weekly_setups={'long': failed})), 'tracked_setup_failed')
        gap = weekly_setups(weeks, daily[-1:], {'price': 96})['long']
        self.assertEqual(gap['status'], 'followup_unavailable')
        self.assertNotIn('risk_per_share', gap)
        fresh = [bar(day + timedelta(weeks=index), price, volume=volume)
                 for index, (price, volume) in enumerate(((95.3, 100), (96, 100), (95.8, 100), (96.3, 100), (99, 250)), 2)]
        rearmed = weekly_setups(weeks + [weekly_recovery] + fresh, daily + fresh, {'price': 99})['long']
        self.assertEqual((rearmed['status'], rearmed['observed_on'], rearmed['pivot']),
                         ('confirmed', fresh[-1]['date'], weekly_recovery['high']))

    def test_initial_breakout_and_mirrored_failed_bearish_probe(self):
        weeks, day = breakout([110] * 37 + [104, 105, 107, 105, 108])
        self.assertEqual(weekly_setups(weeks, [weeks[-1]], None)['long']['family'], 'initial')
        reverse = [dict(row, close=210-row['close'], high=210-row['low'], low=210-row['high']) for row in weeks]
        short = weekly_setups(reverse, [reverse[-1]], {'price': 97.5})['short']
        self.assertEqual((short['family'], short['status'], short['pivot']), ('initial', 'confirmed', 99.5))
        self.assertGreater(short['invalidation'], short['pivot'])
        reclaim = bar(day + timedelta(days=3), 100)
        failed = weekly_setups(reverse, [reverse[-1], reclaim], {'price': 98})['short']
        self.assertEqual(failed['status'], 'failed')
        reverse[-1]['close'] = 100
        probe = weekly_setups(reverse, [reverse[-1]], {'price': 99})['short']
        self.assertEqual(probe['status'], 'failed_probe')
        self.assertNotIn('entry', probe)
