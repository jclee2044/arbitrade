"""Long research order, frozen history and Market Analysis choice boundaries."""
from copy import deepcopy
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest import IsolatedAsyncioTestCase, TestCase

from backend.classroom_decisions import ChartCapture, ClassroomDecisions, payload
from backend.long_watchlist import long_watchlist
from backend.market_analysis import MarketAnalysis
from backend.market_analysis_chat import report_findings, report_voice_evidence
from backend.market_analysis_guidance import assessment_evidence
from backend.market_analysis_models import overview_for_display
from backend.test_book_entry_readings import quiet_retest
from backend.test_classroom_decisions import Provider, answer, capture


def stock(ticker, rs=10, price=95, close=95):
    return dict(ticker=ticker, status='wait', resistance=100, quote=dict(price=price),
                relative_to_market_pct=rs, relative_to_sector_pct=rs / 2,
                weekly_evidence=dict(close=95, prior_12_week_high=100, prior_12_week_low=80),
                daily_evidence=dict(close=close, sma50=90, sma200=85),
                checks=dict(above_average=True, average_slope=True, group=True, market=True,
                            relative_strength=True, overhead=True, volume=False, breakout=False),
                weekly_setups={}, chart_decision=dict(status='valid', choice='wait'))


def report(*rows, market=False, slope=-1):
    return dict(entries=list(rows), market=market, slot='2026-12-15T16:00:00-05:00',
                generated_at='2026-12-15T21:01:00+00:00',
                benchmark_evidence=dict(close=90, trend=dict(slope_pct=slope, average=95)))


def order(view):
    return [r['ticker'] for r in view['entries']]


class PriorityTests(TestCase):
    def test_new_base_before_a_continuation_and_held_cross_is_not_a_sale(self):
        def candidate(symbol, kind, *, grade='qualified', position=None):
            entry = dict(choice='long', setup='daily', reason='Long.', risk_pct=8, grade=grade,
                         setup_kind=kind, crosses=[{}] if kind == 'continuation' else [])
            plan = dict(version='weinstein-investor-v20', entry=entry, position=position)
            return dict(stock(symbol), investor=plan)
        def held(action):
            return dict(source='example', action='hold', close_signal=dict(date='2026-04-07'),
                        trader=dict(fresh=['20'], action=action, summary='Current review.'))
        rows = report(candidate('LATE', 'extended'), candidate('CONT', 'continuation'),
                      candidate('RETEST', 'retest'), candidate('BASE', 'base'),
                      candidate('TOP', 'base', grade='exceptional'),
                      candidate('DIP', 'extended', position=held('hold')),
                      candidate('TRIM', 'extended', position=held('reduce')))
        self.assertEqual(order(long_watchlist(rows)), ['TRIM', 'TOP', 'BASE', 'RETEST', 'CONT', 'LATE', 'DIP'])

    def test_developing_watch_is_ranked_without_upgrading_entry(self):
        def watch(symbol, distance):
            base = dict(state='forming', distance_pct=distance)
            entry = dict(choice='wait', watch=True, developing=base, reason='Base forming.')
            return dict(stock(symbol), investor=dict(version='weinstein-investor-v20', entry=entry))
        rows = report(stock('OTHER'), watch('FAR', -8), watch('CLOSE', -1))
        view = long_watchlist(rows)
        self.assertEqual(order(view), ['CLOSE', 'FAR', 'OTHER'])
        self.assertEqual(view['entries'][0]['investor']['entry']['choice'], 'wait')
        self.assertEqual(order(rows), ['OTHER', 'FAR', 'CLOSE'])

    def test_position_priority_then_long_grade_cross_and_risk(self):
        def row(ticker, grade, risk, cross=False, position=None):
            entry = dict(choice='long', setup='daily', grade=grade, crosses=[{}] if cross else [],
                         risk_pct=risk, reason='Cleared resistance.')
            return dict(stock(ticker), investor=dict(entry=entry, position=position))
        rows = report(row('LOW', 'ordinary', 5), row('CAUTION', 'qualified', 4, True),
                      row('FRESH', 'ordinary', 11, True), row('GOLD', 'exceptional', 13),
                      row('EXIT', 'ordinary', 9, position=dict(source='example', action='sell',
                                                               breached_on='2026-12-15')))
        self.assertEqual(order(long_watchlist(rows)), ['EXIT', 'GOLD', 'FRESH', 'LOW', 'CAUTION'])

    def test_defensive_demotes_broken_daily_trend_and_ignores_bearish_setups(self):
        weak = stock('OLD', 70, close=80)
        weak.update(weekly_setups=dict(short=dict(status='confirmed', entry='in_range')),
                    chart_decision=dict(status='valid', choice='short'))
        lagging = stock('LAG', 55)
        lagging['relative_to_sector_pct'] = -3
        rows = report(weak, lagging, stock('HALF', 35, close=88), stock('BOTH', 8))
        original = deepcopy(rows)
        view = long_watchlist(rows)
        self.assertEqual(order(view), ['BOTH', 'HALF', 'LAG', 'OLD'])
        self.assertEqual(view['entries'][0]['chart_decision']['choice'], 'wait')
        self.assertEqual(rows, original)
        self.assertEqual([r['ticker'] for r in report_findings(rows)['ranked_tickers']], order(view))
        voice = report_voice_evidence(rows, [], [])['findings']
        self.assertEqual([r['ticker'] for r in voice['ranked_tickers']], order(view))

    def test_neutral_proximity_yields_to_resilience_when_defensive(self):
        strong, near = stock('HIGH', 60, price=88), stock('NEAR', 8, price=99)
        self.assertEqual(order(long_watchlist(report(strong, near, slope=1))), ['NEAR', 'HIGH'])
        self.assertEqual(order(long_watchlist(report(strong, near))), ['HIGH', 'NEAR'])
        for changes in [dict(average_slope=False), dict(above_average=False), dict(overhead=False)]:
            altered = deepcopy(near)
            altered['checks'].update(changes)
            self.assertEqual(order(long_watchlist(report(strong, altered, slope=1)))[0], 'HIGH')

    def test_bullish_only_promotes_confirmed_in_range_breakouts(self):
        base = stock('BASE', rs=55, price=99)
        new = stock('NEW', price=103)
        new.update(status='candidate', entry_in_range=True)
        new['checks'].update(volume=True, breakout=True)
        new['weekly_evidence']['close'] = 103
        self.assertEqual(order(long_watchlist(report(base, new, market=True))), ['NEW', 'BASE'])
        for entry in ('extended', 'across_pivot'):
            new.update(weekly_setups=dict(long=dict(status='confirmed', entry=entry)))
            self.assertEqual(order(long_watchlist(report(base, new, market=True))), ['BASE', 'NEW'])
        new.update(weekly_setups={}, entry_in_range=False, quote=dict(price=121))
        self.assertEqual(order(long_watchlist(report(base, new, market=True))), ['BASE', 'NEW'])

    def test_retest_uses_original_pivot_only_with_complete_quiet_hold(self):
        q = quiet_retest()
        held = stock('HELD', price=50.7, close=50.7)
        held.update(weekly_evidence=q['stock_weekly'], weekly_setups=q['weekly_setups'],
                    preview=q['weekly_chart_bars'], resistance=54, daily_evidence=dict(close=50.7, sma50=48, sma200=42))
        r = report(stock('NEAR', 80, price=99), held, market=True)
        self.assertEqual(order(long_watchlist(r)), ['HELD', 'NEAR'])
        self.assertIn('$50.00', long_watchlist(r)['entries'][0]['long_priority'])
        for changes in [dict(followup_complete=False), dict(status='failed'), dict(volume_confirmed=False)]:
            copy = deepcopy(r)
            copy['entries'][1]['weekly_setups']['long'].update(changes)
            self.assertEqual(order(long_watchlist(copy)), ['NEAR', 'HELD'])
        held['weekly_evidence']['volume_vs_prior_4_weeks'] = 1.4
        self.assertEqual(order(long_watchlist(r)), ['NEAR', 'HELD'])

    def test_unknown_and_missing_keep_stable_ties_and_history_last(self):
        missing = stock('GAP', 99)
        missing['daily_evidence']['sma200'] = None
        unavailable = dict(ticker='IPO', status='unavailable')
        view = long_watchlist(report(unavailable, missing, stock('Z'), stock('A'), market=None))
        self.assertEqual(view['long_regime'], 'unknown')
        self.assertEqual(order(view), ['Z', 'A', 'GAP', 'IPO'])

    def test_pinned_and_latest_reorder_without_rewriting_sqlite(self):
        r = report(stock('OLD', 80, close=81), stock('NEW'))
        r['entries'][0]['chart_decision']['choice'] = 'short'
        r['analysis'] = dict(summary='OLD qualified for a short.', status='ready')
        with TemporaryDirectory() as directory:
            service = MarketAnalysis(Path(directory) / 'fixture.sqlite3', None)
            service.store_report(r, 1, r['slot'])
            for view in (service.state()['report'], service.state(1, r['slot'])['report']):
                self.assertEqual(order(view), ['NEW', 'OLD'])
                self.assertIn('No long entry', view['entries'][1]['summary'])
                self.assertNotIn('short', overview_for_display(view))
            self.assertEqual(service.saved_report(1, r['slot']), r)


class LongOnlyTests(IsolatedAsyncioTestCase):
    async def test_breakdown_waits_locally_and_only_report_choices_are_restricted(self):
        chart = ChartCapture.model_validate(capture())
        provider = Provider()
        weak = stock('WEAK', -10, price=79, close=79)
        weak['weekly_evidence'].update(close=79, trend=dict(slope_pct=-2, average=90))
        weak['sector_evidence'] = weak['weekly_evidence']
        weak['weekly_setups'] = dict(short=dict(status='confirmed'))
        with TemporaryDirectory() as directory:
            decisions = ClassroomDecisions(Path(directory) / 'decisions.sqlite3', provider)
            evidence = assessment_evidence(report(weak), weak)
            self.assertNotIn('short', evidence['weekly_setups'])
            self.assertEqual(evidence['entry_reading']['side'], 'wait')
            result = await decisions.decide(chart, market_evidence=evidence)
            self.assertEqual((result['choice'], provider.received), ('wait', []))
            good = stock('GOOD', price=102)
            good.update(status='candidate', entry_in_range=True)
            good['weekly_evidence']['close'] = 102
            good['checks'].update(volume=True, breakout=True)
            provider.response = answer('short')
            result = await decisions.decide(chart, market_evidence=assessment_evidence(report(good, market=True), good))
            self.assertEqual(result['choice'], 'wait')
            self.assertEqual([c['value'] for c in result['questions'][0]['choices']], ['long', 'wait'])
            self.assertIn('short', [c['value'] for c in payload(chart)['questions'][0]['choices']])
