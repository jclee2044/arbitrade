import unittest

from pydantic import ValidationError

from backend.market_analysis import weekly_evidence
from backend.market_analysis_models import verified_overview
from backend.market_report_readings import TickerSummary, display_saved_ticker_summary, render_ticker_summary, ticker_entry_brief, ticker_readings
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
        options = ticker_readings(row)
        self.assertNotIn('weekly_trend', options)
        picked = TickerSummary(ticker='SPCX', highlights=['weekly_trend','sector'], possible_pattern=None)
        summary = render_ticker_summary(row, picked, options)
        for phrase in ('below the 50-day SMA ($144.37)', '200-day SMA is unavailable',
                       '30-week SMA is unavailable with 25 completed weeks', 'XLC was -7.47%', 'Wait on SPCX.'):
            self.assertIn(phrase, summary)
        with self.assertRaises(ValidationError):
            TickerSummary(ticker='SPCX', highlights=['50-week SMA'], possible_pattern=None)
        row['weekly_evidence'] = weekly_evidence(candles(30))
        self.assertIn('30-week SMA', ticker_readings(row)['weekly_trend'])
        self.assertNotIn('SMA change', ticker_readings(row)['weekly_trend'])
        row['weekly_evidence'] = weekly_evidence(candles(34))
        self.assertIn('over four weeks', ticker_readings(row)['weekly_trend'])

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

    def test_saved_failed_probe_keeps_its_entry_level_and_drops_benchmark_detail(self):
        reason = 'The high probed $290.34, but the $275.30 weekly close did not clear $280.28 resistance.'
        row = dict(ticker='IBM', quote={'price': 275.30}, preview=[dict(time='2026-12-11', high=290.34)],
                   weekly_evidence=dict(week='2026-12-11', prior_12_week_high=280.28, prior_12_week_low=217.8, close=275.30),
                   chart_decision=dict(choice='wait', status='valid', entry_reading=dict(side='wait', reason=reason)))
        selection = TickerSummary(ticker='IBM', highlights=['resistance'], possible_pattern=None)
        facts = ticker_readings(row)
        self.assertNotIn('market_trend', facts)
        extra = 'Weekly volume was 1.65× the prior four-week average.'
        row['summary'] = ' '.join([reason, 'The current chart decision is Wait.',
                                   'SPY closed the week at $705.29, below its 30-week SMA of $750.22.',
                                   facts['resistance'], extra])
        old = row['summary']
        for paragraph in [display_saved_ticker_summary({'benchmark': 'SPY'}, row), render_ticker_summary(row, selection, facts)]:
            self.assertTrue(paragraph.startswith('Wait on IBM.'))
            self.assertIn('$275.30', paragraph)
            self.assertEqual(paragraph.count('$280.28'), 1)
            self.assertIn('weekly close above $280.28 with confirming volume', paragraph)
            self.assertNotIn('SPY', paragraph)
        self.assertIn(extra, display_saved_ticker_summary({}, row))
        self.assertEqual(row['summary'], old)
        row['quote'] = None
        row['chart_decision']['entry_reading']['reason'] = 'The cutoff price is unavailable.'
        self.assertEqual(ticker_entry_brief(row), 'Wait on IBM. The cutoff price is unavailable.')

    def test_entry_brief_distinguishes_review_from_screen_and_absent_decisions(self):
        row = dict(ticker='XYZ', chart_decision=dict(status='valid', choice='wait',
                   entry_reading=dict(side='long', reason='The retest held.')))
        self.assertIn('chart review held off', ticker_entry_brief(row))
        row['chart_decision'].update(choice='short', entry_reading=dict(side='short', reason='Support broke.'))
        self.assertEqual(ticker_entry_brief(row), 'XYZ qualified for a short entry at the cutoff. Support broke.')
        row['chart_decision']['status'] = 'no_chart'
        self.assertEqual(ticker_entry_brief(row), '')

    def test_historical_breakdown_and_current_decision_stay_distinct(self):
        row = dict(ticker='NVDA', chart_decision={'choice':'wait'}, sector=None,
                   daily_evidence=dict(close=130.87,sma50=192.83,sma200=201.48),
                   weekly_setups={'short':dict(side='short', observed_on='2026-11-13', status='confirmed',
                      followup_complete=True, pivot=181.46, entry='extended', distance_pct=27.88)})
        facts = ticker_readings(row)
        selection = TickerSummary(ticker='NVDA', highlights=['short_setup'], possible_pattern='double top')
        result = render_ticker_summary(row, selection, facts)
        self.assertEqual(result.count('2026-11-13 breakdown'), 1)
        self.assertIn('27.88% below the $181.46 pivot', result)
        self.assertTrue(result.startswith('Wait on NVDA.'))
        self.assertIn('sector comparison is unavailable', result)
        self.assertTrue(result.endswith('.'))
        self.assertLessEqual(len(result), 400)
