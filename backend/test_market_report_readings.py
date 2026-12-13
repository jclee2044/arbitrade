import unittest

from pydantic import ValidationError

from backend.market_analysis import weekly_evidence
from backend.market_analysis_models import verified_overview
from backend.market_report_readings import TickerSummary, render_ticker_summary, ticker_readings
from backend.weinstein import GROUPS, analyze, in_breakout_range


def candles(count, last=100):
    return [dict(date=str(i), close=last if i == count - 1 else 99, open=99,
                 high=max(100, last) if i == count - 1 else 100, low=90, volume=100)
            for i in range(count)]


class MarketReportAccuracyTests(unittest.TestCase):
    def test_both_ends_of_the_same_entry_band(self):
        for price, inside in [(48, False), (99.99, False), (100, True),
                              (104.99, True), (105, True), (105.01, False)]:
            with self.subTest(price=price):
                bars = candles(52, price)
                result = analyze(bars, bars, bars)
                self.assertEqual(result['checks']['entry_distance'], inside)
                self.assertEqual(in_breakout_range(price, 100), inside)
                self.assertEqual(result['checks']['breakout'], price > 100)
        self.assertIsNone(in_breakout_range(None, 100))

    def test_communication_services_defaults(self):
        for symbol in ('SPCX', 'TTWO', 'NTDOY'):
            self.assertEqual(GROUPS[symbol], 'XLC')

    def test_short_history_does_not_acquire_a_weekly_or_daily_average(self):
        row = dict(ticker='SPCX', sector='XLC', chart_decision={'choice':'wait'},
                   relative_to_sector_pct=-7.47, daily_evidence=dict(close=128.2, sma50=144.37, sma200=None),
                   weekly_evidence=weekly_evidence(candles(25,132.01)))
        options = ticker_readings({}, row)
        self.assertNotIn('weekly_trend', options)
        picked = TickerSummary(ticker='SPCX', highlights=['weekly_trend','sector'], possible_pattern=None)
        summary = render_ticker_summary(row, picked, options)
        for phrase in ('below the 50-day SMA ($144.37)', '200-day SMA is unavailable',
                       '30-week SMA is unavailable with 25 completed weeks', 'XLC was -7.47%', 'decision is Wait.'):
            self.assertIn(phrase, summary)
        with self.assertRaises(ValidationError):
            TickerSummary(ticker='SPCX', highlights=['50-week SMA'], possible_pattern=None)
        row['weekly_evidence'] = weekly_evidence(candles(30))
        self.assertIn('30-week SMA', ticker_readings({}, row)['weekly_trend'])
        self.assertNotIn('SMA change', ticker_readings({}, row)['weekly_trend'])
        row['weekly_evidence'] = weekly_evidence(candles(34))
        self.assertIn('over four weeks', ticker_readings({}, row)['weekly_trend'])

    def test_overview_cannot_publish_a_freeform_average_claim(self):
        report = {'benchmark_evidence':weekly_evidence(candles(35))}
        sentences = ['SPCX was below a 50-week SMA.', 'SPY closed above its falling 200-day average.',
                     'Six watched stocks advanced.']
        result = verified_overview(sentences, report)
        self.assertNotIn('50-week', result)
        self.assertNotIn('200-day', result)
        self.assertEqual(result.count('30-week SMA'), 1)
        self.assertIn('Six watched stocks advanced.', result)
        self.assertEqual(verified_overview(sentences, {}), sentences[-1])

    def test_historical_breakdown_and_current_decision_stay_distinct(self):
        row = dict(ticker='NVDA', chart_decision={'choice':'wait'}, sector=None,
                   daily_evidence=dict(close=130.87,sma50=192.83,sma200=201.48),
                   weekly_setups={'short':dict(side='short', observed_on='2026-11-13', status='confirmed',
                      followup_complete=True, pivot=181.46, entry='extended', distance_pct=27.88)})
        facts = ticker_readings({}, row)
        selection = TickerSummary(ticker='NVDA', highlights=['short_setup'], possible_pattern='double top')
        result = render_ticker_summary(row, selection, facts)
        self.assertEqual(result.count('2026-11-13 breakdown'), 1)
        self.assertIn('27.88% below the $181.46 pivot', result)
        self.assertIn('current chart decision is Wait.', result)
        self.assertIn('sector comparison is unavailable', result)
        self.assertTrue(result.endswith('.'))
        self.assertLessEqual(len(result), 400)
