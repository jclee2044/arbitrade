"""Cutoff and evidence regressions for the two chart assessment paths."""
from copy import deepcopy
from unittest import TestCase

from backend.market_analysis_guidance import directional_wait_reason, entry_reading


def quiet_retest():
    return dict(
        weekly_screen=dict(status='wait', checks=dict(above_average=True, average_slope=True, market=True,
                           group=True, relative_strength=True, overhead=True, breakout=False, volume=False)),
        stock_weekly=dict(close=50.6, week='2025-05-16', prior_12_week_high=54, prior_12_week_low=46,
                          volume_vs_prior_4_weeks=.65),
        weekly_setups=dict(long=dict(status='retested', volume_confirmed=True, pivot=50, entry='in_range',
                           observed_on='2025-05-09', status_on='2025-05-16', followup_as_of='2025-05-16',
                           followup_complete=True, retest_relative_volume=1.1)),
        weekly_chart_bars=[dict(time='2025-05-09', volume=700), dict(time='2025-05-16', low=49.8,
                           high=53.4, close=50.6, volume=180)],
        cutoff_quote=dict(price=50.7),
    )


class BookEntryTests(TestCase):
    def test_four_week_buildup_has_its_own_baseline_and_requires_a_further_rise(self):
        from backend.weinstein import breakout_volume, weekly_participation

        weeks = [dict(volume=v) for v in [100]*8 + [200]*4 + [210]]
        surge, three, four, increased = weekly_participation(weeks)
        self.assertEqual((surge, four, increased), (1.05, 2, True))
        self.assertAlmostEqual(three, 200/112.5)
        self.assertTrue(breakout_volume(weeks)[2])
        self.assertFalse(breakout_volume(weeks, long=False)[2])
        self.assertFalse(breakout_volume(weeks[1:])[2])
        for value in [200, 199]:
            self.assertFalse(breakout_volume(weeks[:-1] + [dict(volume=value)])[2])
        for missing in (None, 0, float('inf'), float('nan')):
            self.assertFalse(breakout_volume([dict(volume=missing)] + weeks[1:])[2])
            self.assertIsNone(breakout_volume(weeks[:-2] + [dict(volume=missing), weeks[-1]])[2])
        self.assertTrue(breakout_volume([dict(volume=100)]*8 + [dict(volume=200)]*3 + [weeks[-1]])[2])

    def test_four_week_confirmation_agrees_across_screen_tracked_pivot_and_capture(self):
        from backend.market_analysis import weekly_evidence
        from backend.market_analysis_guidance import assessment_evidence
        from backend.market_structure import weekly_setups
        from backend.test_market_structure import breakout
        from backend.weekly_capture import WeeklyReadings
        from backend.weinstein import analyze

        weeks, day = breakout([78 + i*.34 for i in range(47)] + [94.0, 93.7, 94.1, 93.8])
        for bar in weeks[-5:-1]:
            bar['volume'] = 200
        weeks[-1]['volume'] = 210
        price = weeks[-1]['close']
        quote = dict(price=price)
        market = [dict(w, close=80+i*.1) for i, w in enumerate(weeks)]
        row = analyze(weeks, market, market)
        setups = weekly_setups(weeks, weeks[-1:], quote)
        self.assertTrue(setups['long']['volume_confirmed'])
        self.assertEqual(setups["long"]["observed_on"], day.isoformat())
        self.assertEqual(row['status'], 'candidate')
        row.update(weekly_setups=setups, quote=quote, weekly_evidence=weekly_evidence(weeks))
        facts = assessment_evidence(dict(slot=day.isoformat()), row)
        self.assertEqual(facts['entry_reading']['side'], 'long')
        self.assertIn('prior four weeks averaged 2.00×', facts['entry_reading']['reason'])
        latest = dict(timestamp=day.isoformat()+'T20:00:00Z', complete=True,
                      high=price+.5, low=price-.5, close=price, volume=210, volume_multiple=1.05,
                      prior_high=row['resistance'], prior_low=90, volume_buildup=row['buildup_multiple'],
                      volume_buildup_four=row['buildup_four_multiple'], volume_increased=True)
        def reading(values):
            return WeeklyReadings.model_validate(dict(latest=values, previous=None)).structure()
        self.assertIn('prior four weeks', reading(latest))
        self.assertNotIn('confirmed by', reading(dict(latest, volume_increased=False)))
        self.assertNotIn('confirmed by', reading(dict(latest, complete=False)))
        self.assertNotIn('confirmed by', reading(dict(latest, high=90, low=88, close=89)))
        latest.pop('volume_buildup_four')
        self.assertNotIn('confirmed by', reading(latest))

    def test_earlier_weekly_close_is_identified_when_the_current_quote_clears_resistance(self):
        facts = quiet_retest()
        facts['weekly_setups'] = {}
        facts['cutoff_quote']['price'] = 54.7
        result = entry_reading(facts)
        self.assertEqual(result['side'], 'wait')
        self.assertIn('weekly close on 2025-05-16 was $50.60', result['reason'])
        self.assertIn('$46.00–$54.00', result['reason'])

    def test_retest_uses_original_pivot_and_contraction_at_its_own_cutoff(self):
        evidence = quiet_retest()
        self.assertIsNone(directional_wait_reason('long', evidence))
        self.assertEqual(entry_reading(evidence)['side'], 'long')
        self.assertIn('$50.00', entry_reading(evidence)['reason'])
        changes = [
            ('weekly_setups', 'long', 'followup_complete', False),
            ('weekly_setups', 'long', 'volume_confirmed', None),
            ('weekly_setups', 'long', 'status', 'failed'),
            ('weekly_setups', 'long', 'entry', 'extended'),
            ('weekly_setups', 'long', 'status_on', '2025-05-09'),
            ('weekly_screen', 'checks', 'group', False),
            ('cutoff_quote', 'price', 49.9),
            ('stock_weekly', 'volume_vs_prior_4_weeks', None),
            ('stock_weekly', 'volume_vs_prior_4_weeks', 1.3),
        ]
        for *path, value in changes:
            with self.subTest(path=path, value=value):
                sample = deepcopy(evidence)
                item = sample
                for key in path[:-1]:
                    item = item[key]
                item[path[-1]] = value
                self.assertIsNotNone(directional_wait_reason('long', sample))
                self.assertEqual(entry_reading(sample)['side'], 'wait')

    def test_heavy_or_unmeasured_retest_week_cannot_borrow_future_daily_volume(self):
        evidence = quiet_retest()
        setup = evidence['weekly_setups']['long']
        evidence['stock_weekly']['volume_vs_prior_4_weeks'] = 1.3
        setup.update(retest_relative_volume=.6, status_on='2025-05-15')
        self.assertIsNotNone(directional_wait_reason('long', evidence))
        setup.update(status_on='2025-05-16')
        self.assertIn('quiet pullback', entry_reading(evidence)['reason'])
        setup.update(status_on='2025-05-19', followup_as_of='2025-05-19')
        self.assertIn('retest-day volume', entry_reading(evidence)['reason'])

    def test_large_breakdown_has_an_entry_distance_limit_without_a_tracked_setup(self):
        series = dict(close=43, prior_12_week_low=50, prior_12_week_high=59, trend=dict(slope_pct=-2, average=53))
        e = dict(stock_weekly=series, benchmark_weekly=series, sector_weekly=series, weekly_screen={'status':'wait'},
                 relative_strength={'vs_benchmark_pct':-8}, cutoff_quote={'price':42})
        self.assertEqual(directional_wait_reason('short', e), 'tracked_entry_out_of_range')
        self.assertIn('5%', entry_reading(e)['reason'])

    def test_viewport_readings_require_the_matching_week_and_visible_history(self):
        from backend.classroom_decisions import ChartCapture, chart_context
        from backend.test_classroom_decisions import capture
        from pydantic import ValidationError

        bar = dict(timestamp='2025-05-16T20:00:00Z', complete=True, high=52, low=49, close=51.5,
                   volume=250, prior_high=50, prior_low=47, volume_multiple=1.2,
                   volume_buildup=2.1, volume_increased=True)
        source = dict(capture(), interval='1w', candle_timestamp=bar['timestamp'], visible_candles=18,
                      weekly_readings=dict(latest=bar, previous=None))
        valid = ChartCapture.model_validate(source)
        self.assertIn('sustained volume buildup', chart_context(valid)['visible_price_volume'])
        for change in [dict(interval='1d'), dict(visible_candles=12), dict(candle_timestamp='2025-05-09T20:00:00Z')]:
            with self.subTest(change=change), self.assertRaises(ValidationError):
                ChartCapture.model_validate(dict(source, **change))
        for patch, expected in [(dict(complete=False), 'unverified'), (dict(volume=None, volume_multiple=None), 'unavailable'),
                                (dict(volume_increased=False), 'without qualifying expansion'),
                                (dict(high=55, close=54), 'extended')]:
            item = ChartCapture.model_validate(dict(source, weekly_readings=dict(latest=dict(bar, **patch), previous=None)))
            self.assertIn(expected, chart_context(item)['visible_price_volume'])

    def test_retest_requires_actual_contraction_from_breakout_volume(self):
        from backend.weekly_capture import WeeklyReadings

        previous = dict(timestamp='2025-05-09T20:00:00Z', complete=True, high=52, low=49, close=51.5,
                        volume=250, prior_high=50, prior_low=47, volume_multiple=2.1,
                        volume_buildup=1.0, volume_increased=True)
        latest = dict(previous, timestamp='2025-05-16T20:00:00Z', low=49.9, close=50.7,
                      prior_high=52, volume_multiple=.9, volume_increased=False)
        for shares, expected in [(250, 'unconfirmed'), (200, 'Quiet long retest')]:
            with self.subTest(shares=shares):
                readings = WeeklyReadings(latest=dict(latest, volume=shares), previous=previous)
                self.assertIn(expected, readings.structure())
