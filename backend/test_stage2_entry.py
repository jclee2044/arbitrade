"""Standalone input-contract and causality checks for the stage review."""
import unittest
from datetime import date, timedelta

from backend.stage2_entry import developing_base, stage2_review, swing_structure


def bar(day, close):
    return dict(date=day.isoformat(), close=close, open=close, low=close-.10,
                high=close+.10, volume=100.0)


def fixture():
    cutoff = date(2024, 8, 14)
    sessions = [cutoff-timedelta(days=n) for n in range(120) if (cutoff-timedelta(days=n)).weekday()<5]
    bars = [bar(d,100.) for d in sessions[:70][::-1]]
    bars[-1] = bar(cutoff, 101.)
    bars[-1]['volume'] = 151.
    prior = [(b['date'], 0, i) for i,b in enumerate(bars[-8:-3])]
    weeks = [bar(cutoff - timedelta(days=5+7*j),100.) for j in reversed(range(52))]
    benchmarks = [dict(w,close=100+i/32) for i,w in enumerate(weeks)]
    spy = {b['date']:dict(close=100.) for b in bars}
    return [bars, weeks, benchmarks, benchmarks, spy, prior, dict(initial_stop=97.)]


def base_weeks(*subsequent):
    # The initial 55 weeks end with prior weakness and a shelf at exactly $100.
    values = [100.]*43 + [92.]*6 + [100.]*6 + list(subsequent)
    weeks = [bar(date(2020, 1, 3) + timedelta(weeks=i), p) for i, p in enumerate(values)]
    for w in weeks[:55]:
        w['high'] = min(w['high'], 100.)
    weeks[44]['low'] = 88.
    return weeks


class DevelopingBaseTests(unittest.TestCase):
    def test_near_shelf_uses_completed_week(self):
        w = base_weeks()
        self.assertIsNone(developing_base(w[:-1], 100.))
        self.assertIsNone(developing_base(w, 89.99))
        result = developing_base(w, 90.)
        self.assertEqual(result['state'], 'forming')
        self.assertAlmostEqual(result['distance_pct'], -10.)
        self.assertEqual(result['observed_on'], w[-1]['date'])
        self.assertNotIn('choice', result)

    def test_same_shelf_through_daily_and_weekly_crossings(self):
        w = base_weeks(104.)
        daily = developing_base(w[:-1], 103.)
        weekly = developing_base(w, 104.)
        self.assertEqual((daily['state'], weekly['state']), ('breakout', 'breakout'))
        self.assertIsNone(daily['breakout_on'])
        self.assertEqual(daily['as_of'], w[-2]['date'])
        self.assertEqual(weekly['breakout_on'], w[-1]['date'])
        self.assertEqual(weekly['observed_on'], w[-2]['date'])
        self.assertEqual((daily['pivot'], weekly['pivot']), (100., 100.))
        self.assertEqual(developing_base(w, 102.)['state'], 'retest')
        self.assertIsNone(developing_base(w, 99.99))

    def test_expiry_does_not_follow_the_high(self):
        w = base_weeks(104., 105., 104., 102., 102., 106., 107.)
        last = developing_base(w[:59], 102.)
        self.assertEqual((last['state'], last['weeks_elapsed'], last['pivot']), ('retest', 4, 100.))
        for end in range(60, len(w)+1):
            self.assertIsNone(developing_base(w[:end], w[end-1]['close']))

    def test_extension_is_hidden_even_between_weekly_bars(self):
        self.assertIsNone(developing_base(base_weeks(), 110.01))
        self.assertIsNone(developing_base(base_weeks(104.), 110.01))
        self.assertIsNone(developing_base(base_weeks(104., 120.), 120.))
        # Pullback can revisit the old pivot inside its original four weeks.
        self.assertEqual(developing_base(base_weeks(104., 120.), 102.)['state'], 'retest')

    def test_failed_weekly_support_cancels_memory(self):
        w = base_weeks(104., 99., 102.)
        self.assertIsNone(developing_base(w[:-1], 99.))
        self.assertIsNone(developing_base(w, 102.))

    def test_reset_requires_two_weekly_closes_below_average(self):
        w = base_weeks(101., 94., 93.)
        self.assertIsNone(developing_base(w[:-1], 94.))
        view = developing_base(w, 93.)
        self.assertEqual((view['state'], view['observed_on']), ('forming', w[-1]['date']))

    def test_prior_weakness_and_range_are_required(self):
        w = base_weeks()
        w[44]['low'] = 60.
        self.assertIsNone(developing_base(w, 100.))
        flat = [bar(date(2020, 1, 3) + timedelta(weeks=i), 100.) for i in range(80)]
        self.assertIsNone(developing_base(flat, 100.))

    def test_missing_or_invalid_history_is_unavailable(self):
        w = base_weeks(104., 105.)
        self.assertIsNone(developing_base(w, float('nan')))
        self.assertIsNone(developing_base(w[:7]+w[8:], 102.))
        self.assertIsNone(developing_base(w[::-1], 102.))
        for k, value in [('high', None), ('date', 'invalid'), ('low', -2.), ('close', 300.)]:
            damaged = [dict(x) for x in w]
            damaged[-1][k] = value
            self.assertIsNone(developing_base(damaged, 102.))


class Stage2Tests(unittest.TestCase):
    def test_minimum_history(self):
        for i in range(4):
            args = fixture()
            args[i] = args[i][-(69 if i==0 else 51 if i==1 else 33):]
            self.assertEqual(stage2_review(*args)['phase'], 'unavailable')

    def test_upside_break_and_risk_cap(self):
        args = fixture()
        result = stage2_review(*args)
        self.assertEqual((result['choice'], result['phase'], result['grade']), ('long', 'early', 'qualified'))
        self.assertEqual(result['max_entry'],105.10)
        args[-1]['initial_stop'] = 85.
        revised = stage2_review(*args)
        self.assertEqual((revised['choice'], revised['max_entry']), ('wait', 100.))
        self.assertFalse(revised['price_ready'])

    def test_missing_volume_and_strict_threshold(self):
        for value in (None, 0., float('nan'), 150.):
            args = fixture()
            args[0][-1]['volume'] = value
            result = stage2_review(*args)
            self.assertEqual(result['choice'],'watch')
            self.assertFalse(result['volume_ok'])
            self.assertTrue(result['price_ready'])

    def test_missing_benchmark_or_alignment(self):
        args = fixture()
        args[4].pop(args[0][-21]['date'])
        self.assertEqual(stage2_review(*args)['phase'],'unavailable')
        args = fixture()
        args[2][-1]['date'] = '2024-08-16'
        self.assertEqual(stage2_review(*args)['phase'],'unavailable')

    def test_bad_bar_and_reverse_order(self):
        args = fixture()
        args[0][-1]['open']=None
        self.assertEqual(stage2_review(*args)['phase'],'unavailable')
        args = fixture()
        args[0].reverse()
        self.assertEqual(stage2_review(*args)['phase'],'unavailable')

    def test_signal_not_backdated(self):
        bars = [bar(date(2024,1,i+1),q) for i,q in enumerate([1,2,7,4,3,5,6,4,3,6.5,6.6])]
        self.assertEqual(swing_structure(bars[:8])['high']['price'],7.1)
        self.assertEqual(swing_structure(bars[:9])['high']['confirmed_on'],bars[8]['date'])
        self.assertIsNone(swing_structure(bars[:9])['event'])
        self.assertEqual(swing_structure(bars[:10])['event'],'CHoCH')
        self.assertIsNone(swing_structure(bars)['event'])

    def test_bos_and_bearish_symmetry(self):
        bars = [bar(date(2024,1,i+1),q) for i,q in enumerate([4,5,2,6,7,4,3,6,8,5,4,9])]
        r = swing_structure(bars)
        self.assertEqual((r['direction'],r['event']),('up','BOS'))
        inverse = [bar(date(2024,1,i+1),12-b['close']) for i,b in enumerate(bars)]
        r = swing_structure(inverse)
        self.assertEqual((r['direction'],r['event']),('down','BOS'))


if __name__=='__main__':
    unittest.main()
