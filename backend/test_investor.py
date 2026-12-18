"""No live market, model, trading, or notification access is needed for these checks."""
from contextlib import closing
from datetime import datetime, timedelta
from pathlib import Path
import sqlite3
import tempfile
import unittest
from unittest.mock import AsyncMock, patch
from uuid import uuid4

from backend.classroom_decisions import ChartCapture, ClassroomDecisions
from backend.desk_agent import DeskAgentRequest, run_desk_agent
from backend.investor import (CONTEXT, VERSION, InvestorHistory, check_session, daily_test, entry_plan,
                              bullish_crosses, continuation_plan, entry_structure, flag_close, grade_entry,
                              flag_profit_review, follow_position, initial_stop, opening_signal, paper_positions,
                              sector_comparison, sma20_comparison, summarize, warning_context)
from backend.investor_context import chart_evidence, direct_action
from backend.market_analysis_chat import answer_question, ReportQuestion, report_voice_evidence
from backend.market_analysis_models import verified_overview
from backend.provider_history import MARKET_ZONE
from backend.test_classroom_decisions import Provider, answer, capture

OPEN = datetime(2025, 9, 8, 9, 30, tzinfo=MARKET_ZONE)


def bar(day, low=99, high=102, close=101, opening=100, volume=100):
    return dict(date=day, open=opening, high=high, low=low, close=close, volume=volume)


def signal():
    return dict(entry_reading=dict(side='wait', reason='Weekly volume insufficient.'),
                weekly_setups={}, weekly_screen=dict(checks=dict.fromkeys(CONTEXT, True)),
                cutoff_quote=dict(price=100))


def plan_for(entry, position=None):
    plan = dict(entry=entry, version=VERSION, position=position, as_of='2025-09-05',
                daily=dict(multiple=2.1), weekly=signal()['entry_reading'])
    return dict(plan, summary=summarize(plan))


def eligible():
    return entry_plan(signal(), dict(confirmed=True, day='2025-09-05', close=100, pivot=99, multiple=2.1),
                      dict(initial_stop=85))


class InvestorRules(unittest.TestCase):
    def test_sma_warning_uses_completed_weeks_separately_from_the_daily_close(self):
        stock = [bar(f'{i:03}', close=100) for i in range(34)]
        stock[-1]['close'] = 106
        market = [bar(b['date'], close=100) for b in stock[-14:]]
        market[-1]['close'] = 125
        weeks = {'MU': stock, 'SPY': market}
        for source, cross in [('paper', dict(date='035', fast=20, slow=50)),
                              ('example', dict(date='035', kind='price', slow=20, close=103, average=104))]:
            position = dict(source=source, action='hold', entry_price=90, entry_date='020',
                            stop=87, close_signal=cross)
            context = warning_context('MU', position, weeks)
            self.assertEqual((context['through'], context['close']), ('033', 106))
            self.assertAlmostEqual(context['sma30'], 100.2)
            self.assertAlmostEqual(context['slope_pct'], .2)
            self.assertAlmostEqual(context['stock_vs_spy_pct'], -15.2)
            plan = plan_for(dict(choice='wait', reason='No entry'), position)
            old = plan['summary']
            self.assertNotIn('Week ending', old)
            plan['warning_context'] = context
            plan['summary'] = summarize(plan)
            self.assertIn('SMA review on 035', plan['summary'])
            self.assertIn('Hold with protection at $87.00', plan['summary'])
            self.assertIn('Week ending 033 · close $106.00 above the 30-week SMA of $100.20.', plan['summary'])
            self.assertIn('SMA change over 4 weeks +0.20%. Relative strength vs SPY over 13 weeks -15.20%.',
                          plan['summary'])
            self.assertEqual('If flat' in plan['summary'], source == 'example')
            report = dict(entries=[dict(ticker='MU', investor=plan)])
            voice = report_voice_evidence(report, [], [])['findings']['ranked_tickers'][0]['investor']
            self.assertEqual(voice['warning_context'], context)
            self.assertEqual(voice['position']['close_signal'], cross)
            self.assertEqual((position['action'], position['stop']), ('hold', 87))

    def test_no_weekly_warning_comparison_without_valid_dated_evidence(self):
        bars = [bar(f'{i:03}') for i in range(34)]
        weeks = {'MU': bars, 'SPY': bars[-14:]}
        pos = dict(action='hold', close_signal=dict(date='033'))
        self.assertIsNotNone(warning_context('MU', pos, weeks))
        for p in (None, dict(action='hold'), dict(pos, action='sell'), dict(pos, action='review'),
                  dict(pos, close_signal=dict(date='032'))):
            self.assertIsNone(warning_context('MU', p, weeks))
        for history in (dict(weeks, MU=bars[1:]), dict(weeks, SPY=bars[-13:]),
                        dict(weeks, SPY=bars[-15:-1]), dict(weeks, MU=[bars[1]] + bars[1:])):
            self.assertIsNone(warning_context('MU', pos, history))
        self.assertIsNone(warning_context('SPY', pos, dict(weeks, SPY=bars)))
        for value in [None, 0, -1, float('inf'), float('nan')]:
            for t in weeks:
                history = dict(weeks, **{t: [bar(weeks[t][0]['date'], close=value)] + weeks[t][1:]})
                self.assertIsNone(warning_context('MU', pos, history))

    def test_sector_comparison_uses_two_distinct_ratios_and_aligned_weeks(self):
        weeks = {t: [bar(f'{j:03}', close=100) for j in range(15)] for t in ('SPY', 'XLC', 'META')}
        for t, close in [('SPY', 125), ('XLC', 110), ('META', 132)]:
            weeks[t][0]['close'] = 200
            weeks[t][-1]['close'] = close
        comparison = sector_comparison('META', 'XLC', weeks)
        self.assertEqual((comparison['from_date'], comparison['through']), ('001', '014'))
        self.assertAlmostEqual(comparison['sector_vs_spy_pct'], -12)
        self.assertAlmostEqual(comparison['stock_vs_sector_pct'], 20)
        entry = dict(choice='wait', watch=True, watch_level=129, reason='Wait for a retest.')
        plan = dict(plan_for(entry), sector_comparison=comparison)
        self.assertIn('XLC vs SPY -12.00%, META vs XLC +20.00%.', summarize(plan))
        report = dict(entries=[dict(ticker='META', investor=plan)])
        voice = report_voice_evidence(report, [], [])['findings']['ranked_tickers'][0]['investor']
        self.assertEqual((voice['entry'], voice['sector_comparison']), ('wait', comparison))
        self.assertIsNone(sector_comparison('META', None, weeks))
        self.assertIsNone(sector_comparison('META', 'META', weeks))
        self.assertIsNone(sector_comparison('META', 'XLK', weeks))
        for invalid in [None, -1, 0, float('nan')]:
            weeks['XLC'][4]['close'] = invalid
            self.assertIsNone(sector_comparison('META', 'XLC', weeks))
        weeks['XLC'][4] = bar('999')
        self.assertIsNone(sector_comparison('META', 'XLC', weeks))
        self.assertIsNone(sector_comparison('META', 'XLC', dict(weeks, XLC=weeks['SPY'][-13:])))

    def test_fast_extension_review_only_on_first_completed_week_without_a_sale(self):
        history = [bar(f'{i:03}', close=100) for i in range(33)]
        weekly = history + [bar('033', high=138, close=136)]
        holding = dict(source='example', action='hold', entry_date='030', entry_price=100, stop=90)
        pos = holding.copy()
        flag_profit_review(pos, weekly, weekly)
        review = pos.pop('profit_review')
        self.assertEqual(pos, holding)
        self.assertEqual((review['date'], review['from_date']), ('033', '030'))
        self.assertAlmostEqual(review['gain_pct'], 36)
        self.assertAlmostEqual(review['sma30'], 101.2)
        self.assertAlmostEqual(review['above_sma_pct'], 100 * (136 / 101.2 - 1))
        pos['profit_review'] = review
        plan = plan_for(dict(choice='wait', reason='No fresh breakout.'), pos)
        self.assertIn('Profit review · 033', plan['summary'])
        self.assertIn('The rapid advance alone does not trigger a trim', plan['summary'])
        self.assertIn('Hold. Protective stop $90.00', plan['summary'])
        self.assertIn('If flat · Wait', plan['summary'])
        spoken = report_voice_evidence(dict(entries=[dict(ticker='MU', investor=plan)]), [], [])
        self.assertEqual(spoken['findings']['ranked_tickers'][0]['investor']['position']['profit_review'], review)
        higher = weekly + [bar('034', high=154, close=150)]
        for b, w in [(higher, higher), (weekly, history), (history, weekly), (weekly, weekly[-20:])]:
            other = holding.copy()
            flag_profit_review(other, b, w)
            self.assertEqual(other, holding)
        for extra in (dict(action='sell'), dict(action='review'), dict(entry_price=108),
                      dict(source='paper', average_cost=140), dict(close_signal={'kind': 'price'})):
            other = dict(holding, **extra)
            flag_profit_review(other, weekly, weekly)
            self.assertNotIn('profit_review', other)
        paper = dict(holding, source='paper', average_cost=110)
        flag_profit_review(paper, weekly, weekly)
        self.assertEqual(paper['profit_review'], review)
        self.assertNotIn('modeled_exit', paper)

    def test_extension_is_measured_from_the_later_of_entry_and_thirteen_weeks_ago(self):
        w = [bar(f'{i:03}', close=100) for i in range(44)] + [bar('044', close=139, high=140)]
        held = dict(source='example', action='hold', entry_date='029', entry_price=95, stop=80)
        pos = held.copy()
        flag_profit_review(pos, w, w)
        self.assertEqual(pos['profit_review']['from_date'], '031')
        w[31]['close'] = 110
        flag_profit_review(held, w, w)
        self.assertNotIn('profit_review', held)
        # A rapid recovery can still be too close to the average.
        high_base = [dict(x, close=122) for x in w[:-1]] + w[-1:]
        other = dict(held, entry_date='042')
        flag_profit_review(other, high_base, high_base)
        self.assertNotIn('profit_review', other)

    def test_only_the_first_price_warning_after_extension_names_the_advance(self):
        weeks = [bar(f'{i:03}', close=100) for i in range(33)] + [bar('033', close=136, high=138)]
        held = dict(source='example', action='hold', entry_date='030', entry_price=100, stop=90)
        bars = weeks + [bar('034', close=99)]
        pos = held.copy()
        flag_close(pos, bars)
        flag_profit_review(pos, bars, weeks)
        self.assertEqual(pos['after_extension'], '033')
        self.assertNotIn('profit_review', pos)
        text = plan_for(dict(choice='wait', reason='Wait.'), pos)['summary']
        self.assertIn('SMA review on 034', text)
        self.assertIn('since the rapid advance on 033', text)
        later = bars + [bar('035', close=110, high=111), bar('036', close=98)]
        flag_close(held, later)
        self.assertEqual(held['close_signal']['date'], '036')
        flag_profit_review(held, later, weeks)
        self.assertNotIn('after_extension', held)

    def test_original_grade_and_first_sma_sale_are_separate_from_the_live_stop(self):
        bars = [bar(f'{i:03}', close=100) for i in range(24)]
        bars[21].update(low=97, close=98)
        bars[22].update(open=96, low=95, close=101)
        bars[23].update(low=98, close=99)
        signal = dict(choice='long', setup='daily', grade='qualified', pivot_sessions=15, pivot=99, max_entry=104,
                      support=91, initial_stop=90, basis='weekly_swing', support_date='015')
        def simulate(history):
            h = InvestorHistory({}, [], history, [], [], [])
            with patch.object(h, 'historical_entry', side_effect=lambda i: signal if i == 19 else None):
                self.assertNotIn('sma20_comparison', h.example(None) or {})
                return h.example(None, compare_first_cross=True)
        self.assertIsNone(simulate(bars[:20]))
        pos = simulate(bars[:22])
        self.assertNotIn('sma20_comparison', pos)
        self.assertEqual(pos['opening_signal'], dict(grade='qualified', pivot=99, basis='early 15-session breakout'))
        self.assertIsNone(sma20_comparison(bars, 19))
        self.assertIsNone(sma20_comparison(bars[:23], 22))
        pos = simulate(bars)
        self.assertEqual(pos['sma20_comparison']['signal_on'], '021')
        self.assertEqual(pos['sma20_comparison']['exit_on'], '022')
        self.assertAlmostEqual(pos['sma20_comparison']['return_pct'], -4)
        self.assertEqual((pos['action'], pos['stop']), ('hold', 90))
        self.assertNotIn('modeled_exit', pos)
        plan = plan_for(dict(choice='wait', reason='No entry'), pos)
        for text in ('Original Long* on 019', 'First close below SMA 20 on 021', 'open of $96.00',
                     'would have returned -4.00%', 'If flat · Wait'):
            self.assertIn(text, plan['summary'])
        spoken = report_voice_evidence(dict(entries=[dict(ticker='AAPL', investor=plan)]), [], [])
        voice = spoken['findings']['ranked_tickers'][0]['investor']['position']
        for key in ('opening_signal', 'signal_date', 'sma20_comparison'):
            self.assertEqual(voice[key], pos[key])
        paper = plan_for(plan['entry'], dict(pos, source='paper'))
        self.assertNotIn('Original', paper['summary'])
        self.assertNotIn('would have returned', paper['summary'])
        spoken = report_voice_evidence(dict(entries=[dict(ticker='AAPL', investor=paper)]), [], [])
        self.assertNotIn('opening_signal', spoken['findings']['ranked_tickers'][0]['investor']['position'])

    def test_sma_comparison_ignores_earlier_cross_and_includes_entry_session(self):
        bars = [bar(f'{i:03}', close=100) for i in range(25)]
        bars[20].update(close=99)
        bars[22].update(close=99)
        bars[23].update(open=101)
        self.assertEqual(sma20_comparison(bars, 22)['exit_on'], '023')
        self.assertAlmostEqual(sma20_comparison(bars, 22)['return_pct'], 1)
        self.assertIsNone(sma20_comparison(bars[:23], 22))

    def test_signal_grade_is_not_the_stop_type(self):
        stop = dict(choice='long', grade='qualified', setup='daily', pivot=105, initial_stop=99,
                    investor_stop=82, basis='50-day SMA')
        self.assertEqual(opening_signal(stop)['basis'], 'trader stop under the 50-day SMA')
        other = dict(stop, investor_stop=99, structure=dict(family='Daily continuation'))
        self.assertEqual(opening_signal(other)['basis'], 'Daily continuation')
        self.assertEqual(opening_signal(dict(other, setup='retest'))['basis'], 'retest')

    def test_probe_keeps_each_sessions_price_and_volume_separate(self):
        bars = [bar(f'{i:03}') for i in range(63)]
        bars[0]['high'] = 105
        bars[60].update(high=109, close=104, volume=230)
        bars[61].update(high=111, close=107, volume=160)
        bars[62].update(high=130, close=125, volume=450)
        h = InvestorHistory({}, [], bars, [], [], [])
        wait = dict(choice='wait', reason='Wait for confirmation.', watch=True)
        with (patch.object(h, 'previous_week', return_value=[('055',)]),
              patch.object(h, 'entry_at_close', side_effect=lambda *_: dict(wait))):
            entry = h.assess(61, {}, None)
            q = entry.pop('resistance_context')
            self.assertEqual(entry, wait)
            self.assertEqual(q, dict(kind='prior_probe', high_on='060', high=109, original=105,
                                     prior_close=104, prior_multiple=2.3, closed_on='061', close=107))
            text = plan_for(dict(entry, resistance_context=q))['summary']
            self.assertIn('above $105.00 on 2.30× volume', text)
            self.assertIn('061 close of $107.00', text)
            self.assertIn('new $109.00 high', text)
            self.assertNotIn('resistance_context', h.assess(62, {}, None))
            self.assertIsNone(h.resistance_context(60, wait))
            for price in (105, 109.01):
                bars[61]['close'] = price
                self.assertIsNone(h.resistance_context(61, wait))
            bars[61]['close'] = 109
            for field, value in (('volume', 150), ('volume', None), ('close', 105.01)):
                with patch.dict(bars[60], {field: value}):
                    self.assertIsNone(h.resistance_context(61, wait))
            bars[55]['volume'] = None
            self.assertIsNone(h.resistance_context(61, wait))

    def test_recent_high_explains_only_the_rejected_daily_continuation(self):
        bars = [bar(f'{i:03}') for i in range(63)]
        bars[60]['high'] = 106
        bars[61].update(high=110, close=108)
        h = InvestorHistory({}, [], bars, [], [], [])
        entry = dict(choice='wait', reason='Original range already broke.', pivot=106, setup='daily',
                     structure=dict(eligible=False))
        with patch.object(h, 'entry_at_close', side_effect=lambda *_: dict(entry)):
            q = h.assess(61, {}, None)
            self.assertEqual(q['resistance_context']['sessions'], 1)
            self.assertIn('1 session before this close', plan_for(q)['summary'])
            self.assertEqual(q['choice'], 'wait')
            for setup in ('weekly', 'retest'):
                self.assertIsNone(h.resistance_context(61, dict(entry, setup=setup)))
            self.assertIsNone(h.resistance_context(61, dict(entry, structure=dict(eligible=True))))
            self.assertIsNone(h.resistance_context(61, dict(entry, pivot=104)))
            with patch.dict(entry, choice='long'):
                self.assertNotIn('resistance_context', h.assess(61, {}, None))
            bars[57]['high'] = 106
            self.assertEqual(h.resistance_context(61, entry)['sessions'], 4)
            bars[56]['high'] = 106
            self.assertIsNone(h.resistance_context(61, entry))

    def test_pivot_strength_uses_matching_closes_and_the_actual_daily_range(self):
        bars = [bar(f'{i:03}', close=100, high=101) for i in range(63)]
        bars[2]['high'] = 130
        bars[50].update(high=103, close=102)
        bars[60].update(high=106, close=105)
        bars[61].update(high=180, close=175)
        spy = {b['date']: dict(close=100) for b in bars}
        spy['060']['close'] = 110
        h = InvestorHistory({}, [], bars, [], [], [], spy)
        entry = dict(eligible(), pivot_sessions=15, pivot=103)
        rs = h.pivot_strength(60, entry)
        self.assertEqual((rs['reference_on'], rs['breakout_on'], rs['interval']), ('050', '060', 'daily'))
        self.assertAlmostEqual(rs['change_pct'], 100 * ((105/110)/(102/100) - 1))
        self.assertNotIn('vs_mean_pct', rs)
        self.assertIsNone(h.pivot_strength(60, dict(entry, pivot_sessions=60)))
        self.assertIsNone(h.pivot_strength(60, dict(entry, setup='retest')))
        self.assertIsNone(h.pivot_strength(60, dict(entry, pivot=104)))
        plan = plan_for(dict(entry, pivot_strength=rs))
        self.assertIn('050 (prior high) and 060 (breakout)', plan['summary'])
        self.assertEqual(plan['entry']['choice'], 'long')
        report = dict(entries=[dict(ticker='ABC', investor=plan)])
        voice = report_voice_evidence(report, [], [])['findings']['ranked_tickers'][0]['investor']
        self.assertEqual(voice['pivot_strength'], rs)
        for bad in (None, 0, float('nan'), float('inf')):
            spy['050']['close'] = bad
            self.assertIsNone(h.pivot_strength(60, entry))
        del spy['050']
        self.assertIsNone(h.pivot_strength(60, entry))

    def test_weekly_strength_keeps_the_breakout_close_and_resistance_week(self):
        weeks = [bar(f'{i:03}', close=100, high=102) for i in range(16)]
        weeks[0]['high'] = 170
        weeks[4].update(high=105, close=104)
        weeks[13].update(high=109, close=108)
        weeks[14].update(date='017', high=150)
        weeks[15].update(date='018', high=180)
        spy = {b['date']: dict(close=100) for b in weeks}
        h = InvestorHistory({}, [], [bar('014', close=120)], weeks, [], [], spy)
        reading = h.pivot_strength(0, dict(choice='long', setup='weekly', pivot=105))
        self.assertEqual((reading['reference_on'], reading['breakout_on'], reading['interval']),
                         ('004', '013', 'weekly'))
        self.assertAlmostEqual(reading['change_pct'], 100 * (108/104 - 1))

    def test_wait_only_adds_the_comparison_for_combined_weakness(self):
        bars = [bar(f'{i:03}', close=100, high=101) for i in range(62)]
        bars[20]['high'] = 103
        bars[60].update(high=105, close=104, volume=300)
        spy = {b['date']: dict(close=100) for b in bars}
        spy['060']['close'] = 130
        h = InvestorHistory({}, [], bars, bars[:60], [], [], spy)
        entry = dict(choice='wait', reason='Overhead resistance.')
        with patch.object(h, 'previous_week', return_value=[('059',)]):
            r = h.pivot_strength(60, entry)
            self.assertAlmostEqual(r['year_change_pct'], -20)
            self.assertAlmostEqual(r['vs_mean_pct'], 100 * (52 * .8 / 51.8 - 1))
            self.assertIn('52-week mean', plan_for(dict(entry, pivot_strength=r))['summary'])
            self.assertEqual(entry, dict(choice='wait', reason='Overhead resistance.'))
            spy['008']['close'] = 200
            self.assertIsNone(h.pivot_strength(60, entry))
            spy['008']['close'] = 100
            bars[60]['volume'] = 150
            self.assertIsNone(h.pivot_strength(60, entry))
            bars[60]['volume'] = 300
            del spy['032']
            self.assertIsNone(h.pivot_strength(60, entry))

    def test_volume_watch_requires_every_other_daily_check(self):
        closes = [80 + i * .5 for i in range(42)] + [104, 101, 99, 98, 97, 98, 102, 103, 102, 104]
        weeks = [bar(f'{i:03}', close=v, high=v+1, low=v-1, opening=v) for i, v in enumerate(closes)]
        bars = [bar(f'{i:03}', close=100, high=101) for i in range(61)]
        bars[-30]['high'] = 105
        bars[-1].update(close=106, high=107, volume=150)
        facts = signal()
        facts['cutoff_quote']['price'] = 106

        def check(stop=94):
            h = InvestorHistory({}, [], bars + [bar('061', high=150)],
                                weeks + [bar('061', low=5, high=150)], [], [])
            with (patch.object(h, 'previous_week', return_value=[('055',)]),
                  patch.object(h, 'anchor', return_value=dict(initial_stop=stop))):
                return h.assess(60, facts, None)

        entry = check()
        self.assertTrue(entry['watch'] and entry['volume_wait'])
        self.assertEqual(entry['choice'], 'wait')
        self.assertIn('1.500×', entry['reason'])
        self.assertFalse({'initial_stop', 'grade', 'max_entry', 'risk_pct', 'structure'} & entry.keys())
        plan = plan_for(entry)
        plan['daily'] = dict(pivot=105, multiple=1.5)
        report = dict(entries=[dict(ticker='ABC', investor=plan)])
        voice = report_voice_evidence(report, [], [])['findings']['ranked_tickers'][0]['investor']
        self.assertEqual((voice['watch'], voice['daily_volume_multiple']), (105, 1.5))
        self.assertIn('insufficient', voice['watch_status'])
        self.assertIn('volume_wait', check(90.10))
        for stop in (90.09, 105):
            self.assertNotIn('volume_wait', check(stop))
        for price in (None, 104, 111):
            facts['cutoff_quote']['price'] = price
            self.assertNotIn('volume_wait', check())
        facts['cutoff_quote']['price'] = 107
        self.assertNotIn('volume_wait', check(90.10))
        facts['cutoff_quote']['price'] = 106
        for key in CONTEXT:
            facts['weekly_screen']['checks'][key] = False
            self.assertNotIn('volume_wait', check())
            facts['weekly_screen']['checks'][key] = True
        for prior in (dict(followup_complete=False), dict(status='failed', pivot=105)):
            facts['weekly_setups']['long'] = prior
            self.assertNotIn('volume_wait', check())
        facts['weekly_setups'].clear()
        for volume in (None, 0):
            bars[-1]['volume'] = volume
            self.assertNotIn('volume_wait', check())
        bars[-1]['volume'] = 151
        self.assertEqual(check()['choice'], 'long')
        bars[-1]['volume'] = 149
        weeks[-2]['low'] = 65
        self.assertNotIn('volume_wait', check())

    def test_weekly_followup_identifies_the_completed_breakout_week(self):
        closes = [80 + i * .5 for i in range(42)] + [104, 101, 99, 98, 97, 98, 102, 103, 102, 104]
        weeks = [bar(f'{i:03}', close=v, high=v+1, low=v-1) for i, v in enumerate(closes)]
        history = InvestorHistory({}, [], [], weeks + [bar('052', close=106), bar('057', close=107)], [], [])
        facts = signal()
        facts['entry_reading'] = dict(side='long', reason='Weekly participation confirmed.')
        facts['weekly_screen']['breakout_level'] = 105
        facts['cutoff_quote']['price'] = 106

        def assess(day, stop=94):
            return history.weekly_range(day, facts, None, dict(initial_stop=stop), [])

        self.assertNotIn('weekly_breakout_on', assess('052'))
        self.assertNotIn('weekly_breakout_on', assess('053', 80))
        entry = assess('054')
        self.assertEqual((entry['choice'], entry['weekly_breakout_on']), ('long', '052'))
        self.assertNotIn('057', entry['reason'])
        plan = plan_for(entry)
        self.assertIn('052 weekly breakout', plan['summary'])
        report = dict(entries=[dict(ticker='ABC', investor=plan)])
        voice = report_voice_evidence(report, [], [])['findings']['ranked_tickers'][0]['investor']
        self.assertEqual(voice['weekly_breakout_on'], '052')

    def test_revisit_tracks_actual_watch_and_uses_only_completed_volume(self):
        bars = [bar((OPEN + timedelta(days=i)).date().isoformat(), close=104) for i in range(70)]
        bars[63].update(volume=250, close=105)
        bars[65].update(close=103, low=102, high=104, volume=99)
        bars[66].update(close=85, low=83)
        h = InvestorHistory({}, [], bars, [], [], [])

        def breakout(i):
            if i == 63:
                return dict(multiple=2.5, volume=250, cleared_52_week_high=100)

        with (patch.object(h, 'daily', side_effect=breakout),
              patch.object(h, 'historical_entry', return_value=dict(watch_level=100)) as prior):
            test = h.retest_review(65)
            prior.assert_called_once_with(63)
            self.assertEqual(test['status'], 'quiet')
            self.assertEqual(test['vs_break'], 99/250)
            self.assertEqual(test['vs_five'], 99/130)
            plan = plan_for(dict(choice='wait', reason='Sector weak.', retest_review=test))
            self.assertIn('Retest of $100.00 from ' + bars[63]['date'], plan['summary'])
            self.assertIn('Quiet pullback.', plan['summary'])
            report = dict(entries=[dict(ticker='AAPL', investor=plan)])
            voice = report_voice_evidence(report, [], [])['findings']['ranked_tickers'][0]['investor']
            self.assertEqual((voice['entry'], voice['retest_review']), ('wait', test))
            self.assertEqual(h.retest_review(66)['status'], 'failed')
            self.assertIsNone(h.retest_review(67))
            bars[65]['low'] = 102.01
            self.assertIsNone(h.retest_review(65))
            bars[65].update(low=99, close=105)
            self.assertEqual(h.retest_review(65)['status'], 'higher_or_flat')
            bars[65].update(close=100, volume=130)
            self.assertEqual(h.retest_review(65)['status'], 'volume')
            for bad in (0, None, float('nan'), -1):
                bars[65]['volume'] = bad
                self.assertEqual(h.retest_review(65)['status'], 'unavailable')
            bars[65]['volume'] = 40
            bars[64]['volume'] = None
            self.assertEqual(h.retest_review(65)['status'], 'unavailable')
            prior.return_value = dict(watch=True)
            self.assertIsNone(h.retest_review(65))
            prior.return_value = dict(watch_level=100)
            h.days[65] = (OPEN + timedelta(days=63+92)).date().isoformat()
            self.assertIsNone(h.retest_review(65))

    def test_long_base_watch_distinguishes_a_cleared_high_from_a_buy(self):
        weeks = [bar(f'{i:03}', low=98, high=102, close=100) for i in range(82)]
        weeks[55]['high'] = 105
        for w in weeks[58:64]:
            w.update(low=82, close=85)
        bars = [bar(f'{i:03}', close=100) for i in range(111)]
        bars[-2]['high'] = 103
        bars[-1].update(close=107, high=108, volume=250)
        spy = {b['date']: dict(close=100) for b in bars}
        facts = signal()
        checks = facts['weekly_screen']['checks']
        checks['overhead'] = False
        facts['cutoff_quote']['price'] = 107

        def check(stop=82):
            h = InvestorHistory({}, [], bars + [bar('111', high=150)],
                                weeks + [bar('110', high=108), bar('111', high=155)], [], [], spy)
            with (patch.object(h, 'previous_week', return_value=[('109',)]),
                  patch.object(h, 'anchor', return_value=dict(initial_stop=stop))):
                return h.assess(110, facts, None)

        entry = check()
        self.assertTrue(entry['watch'])
        self.assertEqual(entry['choice'], 'wait')
        self.assertEqual(entry['watch_level'], 105)
        self.assertIn('50-day SMA alternative', entry['reason'])
        self.assertIn('27-week base', entry['reason'])
        self.assertFalse({'initial_stop', 'risk_pct', 'max_entry', 'grade'} & entry.keys())
        plan = plan_for(entry)
        plan['daily']['pivot'] = 103
        report = dict(entries=[dict(ticker='AAPL', investor=plan)])
        voice = report_voice_evidence(report, [], [])['findings']['ranked_tickers'][0]['investor']
        self.assertEqual(voice['watch'], 105)
        self.assertIn('retest', voice['watch_status'])
        self.assertNotIn('50-day', check(95)['reason'])
        for q in (None, 104, 105, 111):
            facts['cutoff_quote']['price'] = q
            self.assertNotIn('watch_level', check())
        facts['cutoff_quote']['price'] = 107
        for k in CONTEXT[:4]:
            checks[k] = False
            self.assertNotIn('watch_level', check())
            checks[k] = True
        for prior in (dict(followup_complete=False), dict(status='failed', pivot=105)):
            facts['weekly_setups']['long'] = prior
            self.assertNotIn('watch_level', check())
        facts['weekly_setups'].clear()
        for volume in (130, 200):
            bars[-1]['volume'] = volume
            explanation = check()
            self.assertNotIn('watch_level', explanation)
            self.assertIn('cleared the prior 52-week high', explanation['reason'])
            self.assertNotIn('needs confirmation of clearance', explanation['reason'])
        bars[-1]['volume'] = 250
        for end in (None, 110):
            spy['110']['close'] = end
            self.assertNotIn('watch_level', check())
        spy['110']['close'] = 100
        for i in range(56, 61):
            bars[i]['close'] = 102
        self.assertNotIn('watch_level', check())
        self.assertIn('watch_level', check(95))
        weeks[-4]['high'] = 105
        self.assertNotIn('watch_level', check(95))
        weeks[-4]['high'] = 110
        self.assertNotIn('cleared the prior 52-week high', check(95)['reason'])

    def test_year_high_with_two_distant_stops_needs_a_sound_base_for_watch_only(self):
        weeks = [bar(f'{i:03}', low=80, high=95, close=85) if i < 55
                 else bar(f'{i:03}', low=98, high=102, close=100) for i in range(82)]
        weeks[55]['high'] = 105
        weeks[70]['high'] = 103
        for w in weeks[72:75]:
            w.update(low=86, close=88)
        bars = [bar(f'{i:03}', low=85, high=101, close=89) for i in range(111)]
        bars[-2]['high'] = 103
        bars[-1].update(close=107, high=108, volume=250)
        spy = {b['date']: dict(close=100) for b in bars}
        facts = signal()
        facts['cutoff_quote']['price'] = 107
        checks = facts['weekly_screen']['checks']
        checks['overhead'] = False

        def check():
            h = InvestorHistory({}, [], bars, weeks + [bar('110', high=150)], [], [], spy)
            with (patch.object(h, 'previous_week', return_value=[('109',)]),
                  patch.object(h, 'anchor', return_value=dict(initial_stop=82))):
                return h.assess(110, facts, None)

        entry = check()
        self.assertEqual(entry['choice'], 'wait')
        self.assertTrue(entry['watch'])
        self.assertEqual(entry['watch_level'], 105)
        self.assertIn('Both exceed 15%', entry['reason'])
        self.assertIn('50-day SMA', entry['reason'])
        self.assertFalse({'initial_stop', 'risk_pct', 'max_entry', 'grade'} & entry.keys())
        self.assertIn('No entry', plan_for(entry)['summary'])
        checks['relative_strength'] = False
        self.assertNotIn('watch_level', check())
        checks['relative_strength'] = True
        bars[-1]['volume'] = 200
        self.assertNotIn('watch_level', check())
        bars[-1]['volume'] = 250
        weeks[73]['low'] = 65
        self.assertNotIn('watch_level', check())

    def test_advance_watch_uses_only_known_range_and_no_trade_fields(self):
        closes = [80 + i * .5 for i in range(42)] + [104, 101, 99, 98, 97, 98, 102, 103, 102, 104]
        weeks = [bar(f'{i:03}', close=v, high=v+1, low=v-1, opening=v)
                 for i, v in enumerate(closes)]
        bars = [bar(f'{i:03}', low=97, close=100, high=101) for i in range(61)]
        bars[-30]['high'] = 105
        bars[-1].update(close=104, high=104.5, volume=150)
        facts = signal()
        facts['cutoff_quote']['price'] = 104

        def check():
            history = InvestorHistory({}, [], bars + [bar('061', high=125, close=125)],
                                      weeks + [bar('061', low=42, high=130)], [], [])
            with patch.object(history, 'previous_week', return_value=[('055',)]):
                return history.assess(60, facts, None)

        entry = check()
        self.assertTrue(entry['watch'])
        self.assertEqual(entry['choice'], 'wait')
        self.assertIn('Watch $105.00', entry['reason'])
        self.assertIn('more than 1.5×', plan_for(entry)['summary'])
        self.assertFalse({'grade', 'initial_stop', 'max_entry', 'risk_pct', 'structure'} & entry.keys())
        for q in (None, 90, 105, 106):
            facts['cutoff_quote']['price'] = q
            self.assertNotIn('watch', check())
        facts['cutoff_quote']['price'] = 104
        for key in CONTEXT:
            facts['weekly_screen']['checks'][key] = False
            self.assertNotIn('watch', check())
            facts['weekly_screen']['checks'][key] = True
        for setup in (dict(status='failed', pivot=105), dict(followup_complete=False)):
            facts['weekly_setups']['long'] = setup
            self.assertNotIn('watch', check())
        facts['weekly_setups'].clear()
        weeks[-2]['low'] = 85
        self.assertNotIn('watch', check())
        weeks[-2]['low'] = 101
        self.assertTrue(check()['watch'])
        bars[-1]['volume'] = None
        self.assertNotIn('watch', check())
        bars[-1]['volume'] = 100
        bars[-1]['high'] = 106
        self.assertNotIn('watch', check())
        bars[-1]['high'] = 104.5
        bars[0]['high'], bars[-30]['high'] = 105, 101
        self.assertNotIn('watch', check())

    def test_daily_wait_explains_range_and_risk_without_creating_an_entry(self):
        weeks = [bar(f'{i:03}', low=96, high=101, close=99) for i in range(52)]
        weeks[-9].update(high=105)
        weeks[-7].update(low=70)
        # The week ending on the signal date must not set the stop or the range.
        weeks.append(bar('060', low=40, high=125, close=106))
        h = InvestorHistory({}, [], [weeks[-1]], weeks, [], [])
        facts = signal()
        facts['cutoff_quote']['price'] = 106
        daily = dict(day='060', pivot=105, close=106, multiple=1.2, confirmed=False)
        with patch.object(h, 'daily', return_value=daily):
            entry = h.assess(0, facts, None)
        self.assertEqual(entry['choice'], 'wait')
        for word in ('1.200×', '33.3% reaction', '$69.99', '33.97%', '15% limit'):
            self.assertIn(word, entry['reason'])
        for key in ('initial_stop', 'risk_pct', 'max_entry', 'grade', 'structure'):
            self.assertNotIn(key, entry)
        self.assertIn(entry['reason'], plan_for(entry)['summary'])

    def test_daily_obstacles_require_a_fresh_in_band_close_and_quote(self):
        weeks = [bar(f'{i:03}', low=90, high=101, close=100) for i in range(52)]
        h = InvestorHistory({}, [], [], weeks, [], [])
        daily = dict(close=102, pivot=101)
        for close, quote in [(101, 102), (107, 107), (102, None), (102, 100), (102, 107)]:
            self.assertEqual(h.daily_obstacles('060', dict(daily, close=close), h.anchor('060'), quote), '')
        at_limit = h.daily_obstacles('060', daily, dict(initial_stop=86.70), 102)
        self.assertNotIn('would risk', at_limit)
        self.assertIn('would risk', h.daily_obstacles('060', daily, dict(initial_stop=86.69), 102))

    def test_distinct_base_and_continuation_before_breakout(self):
        def weeks(closes):
            return [bar(f'w{i:02}', close=p, high=p+1, low=p-1, opening=p) for i, p in enumerate(closes)]
        # An advance, a horizontal range and a pullback near the rising mean.
        advance = weeks([80 + i * .5 for i in range(42)] + [104, 101, 99, 98, 97, 98, 102, 103, 102, 104])
        setup = entry_structure(advance, 105, 106)
        self.assertEqual(setup['family'], 'Continuation breakout')
        self.assertEqual(setup['ceiling_date'], 'w42')
        self.assertFalse(entry_structure(advance[:45], 105, 106)['eligible'])
        self.assertFalse(entry_structure(advance, 104, 106)['eligible'])
        self.assertFalse(entry_structure(advance, 108, 111)['eligible'])
        late = advance[:-2] + weeks([106, 107])
        self.assertFalse(entry_structure(late, 108, 109)['eligible'])
        self.assertIn('week ending w42', entry_structure(late, 108, 109)['reason'])
        extended = weeks([80 + i * .5 for i in range(42)] + [136, 130, 129, 126, 126, 130, 132, 134, 132, 135])
        self.assertIn('above its 30-week', entry_structure(extended, 137, 138)['reason'])
        # Recovery from a decline. A horizontal top without prior weakness fails.
        recovery = weeks([95] * 26 + [112, 108, 104, 100, 97, 95, 93, 92, 91, 90] +
                         [91, 94, 95, 98, 101, 100, 98, 96, 95, 95, 97, 98, 99, 100, 99, 101])
        self.assertEqual(entry_structure(recovery, 102, 103)['family'], 'Base breakout')
        self.assertFalse(entry_structure(weeks([100] * 52), 101, 102)['eligible'])

    def test_bearish_cross_is_a_dated_review_with_stop_precedence(self):
        base = [bar(f'{i:03}', close=100) for i in range(100)]
        bars = base + [bar('100', close=99)]
        position = dict(source='example', action='hold', entry_date='050', entry_price=100, stop=90)
        for data in (bars[-20:], bars[:-1], bars + [bar('101', close=98)]):
            flag_close(position, data)
            self.assertNotIn('close_signal', position)
        for action in ('sell', 'review'):
            other = dict(position, action=action)
            flag_close(other, bars)
            self.assertNotIn('close_signal', other)
        later = dict(position, entry_date='101')
        flag_close(later, bars)
        self.assertNotIn('close_signal', later)
        flag_close(position, bars)
        self.assertEqual(position['close_signal'], dict(fast=20, slow=50, date='100'))
        self.assertNotIn('modeled_exit', position)
        plan = plan_for(dict(choice='wait', reason='No entry'), position)
        self.assertIn('SMA review', plan['summary'])
        self.assertIn('stop plan still says Hold with protection at $90.00', plan['summary'])
        self.assertNotIn('Hold.', plan['summary'])
        report = dict(entries=[dict(ticker='MU', investor=plan)])
        overview = verified_overview(['Hold.'], report)
        self.assertIn('SMA review', overview)
        self.assertIn('A cross alone does not trigger a sale', overview)
        self.assertIn('stop plan still says Hold with protection at $90.00', overview)
        spoken = report_voice_evidence(report, [], [])['findings']['ranked_tickers'][0]
        self.assertEqual(spoken['investor']['position']['close_signal'], position['close_signal'])
        # The 20/50 pair is already inverted when 50/100 crosses.
        slower = dict(position, source='paper')
        del slower['close_signal']
        flag_close(slower, base[:50] + [bar('051', close=101)] * 30 +
                   [bar('081', close=98.5)] * 20 + [bar('100', close=97)])
        self.assertEqual(slower['close_signal']['slow'], 100)

    def test_first_close_below_20_is_separate_from_sma_pair_and_stop(self):
        bars = [bar(f'{i:03}', close=100) for i in range(20)] + [bar('020', close=99)]
        position = dict(source='example', action='hold', entry_date='001', entry_price=100, stop=90)
        flag_close(position, bars)
        self.assertEqual(position['close_signal'], dict(kind='price', date='020', close=99, average=99.95, slow=20))
        plan = plan_for(dict(choice='wait', reason='No entry'), position)
        report = dict(entries=[dict(ticker='MU', investor=plan)])
        for s in (plan['summary'], verified_overview(['Hold.'], report)):
            self.assertIn('$99.00 close crossed below the 20-day SMA at $99.95', s)
            self.assertIn('stop plan still says Hold with protection at $90.00', s)
            self.assertIn('No sale assumed', s)
        self.assertEqual(position['action'], 'hold')
        for action in ('hold', 'sell'):
            other = dict(source='paper', action=action, entry_date='001')
            flag_close(other, bars + [bar('021', close=98)] if action == 'hold' else bars)
            self.assertNotIn('close_signal', other)

    def test_daily_recovery_needs_a_real_range_and_dated_benchmark(self):
        weeks = [bar(f'{i*5:03}', close=80+.4*i, low=79+.4*i, high=81+.4*i) for i in range(60)]
        bars = [bar(f'{i:03}', close=100, high=102, low=99) for i in range(210, 301)]
        bars[-9].update(high=105)
        bars[-3].update(low=96)
        bars[-1].update(close=106, high=107)
        spy = {b['date']: dict(close=100) for b in bars}
        facts = signal()
        facts['cutoff_quote']['price'] = 106
        daily = dict(close=106, day='300', multiple=2.1, pivot=105)
        def check():
            return continuation_plan(bars, weeks, spy, facts, daily, dict(initial_stop=93))
        plan = check()
        self.assertEqual(plan['structure']['low_date'], '298')
        self.assertEqual(plan['pivot_sessions'], 60)
        self.assertEqual(plan['choice'], 'long')
        facts['weekly_screen']['checks']['relative_strength'] = False
        self.assertIn('weekly checks', check()['caveat'])
        del spy['237']
        self.assertIsNone(check())
        spy['237'] = dict(close=100)
        facts['weekly_screen']['checks']['group'] = False
        self.assertIsNone(check())
        facts['weekly_screen']['checks']['group'] = True
        bars[-2].update(high=105.5)
        daily.update(pivot=105.5)
        self.assertIsNone(check())

    def test_early_trader_exception_cannot_reuse_a_recent_failure(self):
        weeks = [bar(f'{i*5:03}', close=80+.4*i) for i in range(60)]
        bars = [bar(f'{i:03}', close=100, high=102, low=99) for i in range(210, 301)]
        bars[-22].update(high=106)
        bars[-9].update(low=96, close=97)
        bars[-1].update(close=104, high=105)
        facts = signal()
        facts['cutoff_quote']['price'] = 104
        facts['weekly_screen']['checks']['relative_strength'] = False
        failed = dict(status='failed', pivot=105, status_on='285', followup_complete=True)
        facts['weekly_setups']['long'] = failed
        daily = dict(close=104, day='300', multiple=2.3, pivot=106)
        spy = {b['date']: dict(close=100) for b in bars}

        def check():
            return continuation_plan(bars, weeks, spy, facts, daily, dict(initial_stop=93))

        self.assertIsNone(check())
        failed['status_on'] = '284'
        plan = check()
        self.assertEqual(plan['pivot_sessions'], 15)
        self.assertEqual(grade_entry(plan, dict(daily, confirmed=False), bars, 3)['grade'], 'qualified')
        self.assertIn('investor entry remains Wait', plan['caveat'])
        self.assertIn('13-week', plan['caveat'])
        daily['multiple'] = 2
        self.assertIsNone(check())
        daily['multiple'] = 2.3
        failed['followup_complete'] = False
        self.assertIsNone(check())

    def test_alternate_stop_needs_a_rising_average_or_a_nearby_reaction(self):
        weeks = [bar(f'{i*5:03}', close=80+.4*i) for i in range(60)]
        bars = [bar(f'{i:03}', close=100, high=102, low=99) for i in range(210, 301)]
        bars[-12].update(high=105)
        bars[-1].update(close=106, high=107)
        facts = signal()
        facts['cutoff_quote']['price'] = 106
        daily = dict(close=106, day='300', multiple=2.1, pivot=105)
        spy = {b['date']: dict(close=100) for b in bars}

        def check():
            return continuation_plan(bars, weeks, spy, facts, daily, dict(initial_stop=80))

        plan = check()
        self.assertEqual(plan['basis'], '50-day SMA')
        self.assertEqual(plan['investor_stop'], 80)
        self.assertLessEqual(plan['risk_pct'], 15)
        self.assertIn('50-day SMA', plan['caveat'])
        for b in bars[-55:-50]:
            b.update(close=102)
        self.assertIsNone(check())
        for b in bars[-55:-50]:
            b.update(close=100)
        bars[-5].update(low=96)
        self.assertEqual(check()['basis'], 'daily reaction low')
        daily['multiple'] = 1.99
        self.assertIsNone(check())

    def test_daily_requires_completed_prior_week_and_strict_relaxed_volume(self):
        data = [bar(str(d), high=100, close=99) for d in range(61)]
        prior = [(str(d),) for d in range(53, 57)]
        last = data[-1]
        last.update(close=103, high=104, volume=150)
        self.assertFalse(daily_test(data, prior)['confirmed'])
        last['volume'] = 151
        self.assertTrue(daily_test(data, prior)['confirmed'])
        self.assertIsNone(daily_test(data[1:], prior))
        last['close'] = 105.01
        self.assertFalse(daily_test(data, prior)['confirmed'])
        data[53]['volume'] = None
        self.assertIsNone(daily_test(data, prior))

    def test_recent_cross_must_still_hold_and_expire(self):
        base = [bar(str(i), close=100) for i in range(100)]
        self.assertEqual(bullish_crosses(base), [])
        first = base + [bar('cross', close=101)]
        events = bullish_crosses(first)
        self.assertEqual([(c['fast'], c['slow'], c['date']) for c in events],
                         [(20, 50, 'cross'), (50, 100, 'cross')])
        self.assertEqual(bullish_crosses(first + [bar('reverse', close=97)]), [])
        self.assertEqual(bullish_crosses(first + [bar('next', close=101)] * 9), events)
        self.assertEqual(bullish_crosses(first + [bar('next', close=101)] * 10), [])
        self.assertEqual(bullish_crosses(first[-50:]), [])
        # Price can reclaim a falling SMA while the two averages remain inverted.
        self.assertEqual(bullish_crosses(base[:30] + [bar('low', close=90)] * 20 +
                                         [bar('rally', close=102)]), [])

    def test_grading_never_promotes_wait_or_erases_a_caveat(self):
        bars = [bar('prior', close=100)] * 100 + [bar('cross', close=102)]
        full = dict(multiple=2.01, confirmed=True)
        wait = dict(choice='wait')
        self.assertEqual(grade_entry(wait, full, bars, 10), wait)
        for ratio in (1.5001, 1.99, 2):
            plan = grade_entry(eligible(), dict(full, multiple=ratio), bars, 10)
            self.assertEqual(plan['grade'], 'qualified')
            self.assertIn('Long*', plan_for(plan)['summary'])
            self.assertIn('SMA 20 crossed above SMA 50', plan['quality_note'])
        for strength in (0, None, -1):
            self.assertEqual(grade_entry(eligible(), full, bars, strength)['grade'], 'ordinary')
        self.assertEqual(grade_entry(eligible(), full, bars, 1)['grade'], 'ordinary')
        self.assertEqual(grade_entry(eligible(), full, [], 1)['grade'], 'ordinary')
        weekly = dict(eligible(), setup='weekly')
        self.assertEqual(grade_entry(weekly, full, [], 1)['grade'], 'ordinary')
        self.assertEqual(grade_entry(weekly, None, [], 1)['grade'], 'ordinary')
        self.assertEqual(grade_entry(weekly, dict(full, multiple=1.7), [], 1)['grade'], 'ordinary')

    def test_wait_explains_independent_volume_and_overhead(self):
        facts = signal()
        facts['weekly_screen']['checks']['overhead'] = False
        daily = dict(confirmed=False, pivot=99, close=100, multiple=1.324)
        plan = entry_plan(facts, daily, dict(initial_stop=90))
        self.assertEqual(plan['choice'], 'wait')
        for clue in ('Weekly volume', '1.324×', 'exceed 1.5×', 'overhead'):
            self.assertIn(clue, plan['reason'])

    def test_wait_distinguishes_a_daily_break_from_a_probe_or_an_extended_price(self):
        facts = signal()
        facts['entry_reading']['reason'] = 'The weekly close on 2023-12-15 was inside the range.'
        facts['cutoff_quote']['price'] = 48.61
        daily = dict(day='2023-12-18', confirmed=False, pivot=48.27, high=49.20, close=48.61, multiple=1.184)
        result = entry_plan(facts, daily, None)
        self.assertEqual(result['choice'], 'wait')
        for text in ('weekly close on 2023-12-15', 'daily close on 2023-12-18 was $48.61',
                     'above the 60-session high of $48.27', '1.184×', 'exceed 1.5×'):
            self.assertIn(text, result['reason'])
        test = entry_plan(facts, dict(daily, close=48.27), None)
        self.assertIn('daily high on 2023-12-18 reached $49.20', test['reason'])
        self.assertIn('did not clear', test['reason'])
        self.assertNotIn('above the 60-session high', test['reason'])
        self.assertIn('beyond the 5% entry band', entry_plan(facts, dict(daily, close=51, high=52), None)['reason'])
        facts['cutoff_quote']['price'] = 47
        self.assertIn('outside the daily entry band', entry_plan(facts, daily, None)['reason'])

    def test_daily_cannot_bypass_context_or_risk(self):
        daily = dict(confirmed=True, day='2025-09-05', close=100, pivot=99, multiple=2.1)
        self.assertEqual(eligible()['choice'], 'long')
        self.assertEqual(eligible()['max_entry'], 100)
        for check in CONTEXT:
            evidence = signal()
            evidence['weekly_screen']['checks'][check] = None
            self.assertEqual(entry_plan(evidence, daily, dict(initial_stop=85))['choice'], 'wait')
        high_risk = entry_plan(signal(), daily, dict(initial_stop=84.99))
        self.assertIn('15% entry limit', high_risk['reason'])
        self.assertEqual(high_risk['choice'], 'wait')
        for setup in [dict(status='failed', pivot=99), dict(followup_complete=False)]:
            evidence = dict(signal(), weekly_setups=dict(long=setup))
            self.assertEqual(entry_plan(evidence, daily, dict(initial_stop=85))['choice'], 'wait')
        self.assertEqual(entry_plan(signal(), daily, None)['choice'], 'wait')

    def test_initial_stop_rounding_and_incomplete_base(self):
        weeks = [bar(str(i), low=90.349998) for i in range(12)]
        self.assertIsNone(initial_stop(weeks[1:]))
        self.assertEqual(initial_stop(weeks)['initial_stop'], 90.34)

    def test_no_time_exit_and_gap_uses_lower_open(self):
        rows = [bar((OPEN + timedelta(days=i)).date().isoformat()) for i in range(421)]
        anchor = dict(initial_stop=87)
        self.assertEqual(follow_position(rows, [], 100, anchor)['action'], 'hold')
        rows[-1].update(open=84, low=80, close=98)
        hit = follow_position(rows, [], 100, anchor)
        self.assertEqual((hit['action'], hit['modeled_exit'], hit['gap']), ('sell', 84, True))
        self.assertIn('-16.00% over 420 days', plan_for(eligible(), hit)['summary'])
        self.assertNotIn('modeled_exit', follow_position(rows, [], 100, anchor, paper=True))

    def test_raise_cannot_stop_out_on_recovery_day_and_never_lowers(self):
        old = [bar(str(i), low=89, close=94) for i in range(33)]
        bars = [bar('2025-09-08', high=120), bar('2025-09-09', low=103, high=112, close=109),
                bar('2025-09-12', low=106, high=120, close=118), bar('2025-09-15', low=94)]
        anchor = dict(initial_stop=87)
        first = follow_position(bars[:2], old, 100, anchor)
        self.assertEqual(first['stop'], 87)
        recovered = follow_position(bars[:3], old + [bars[2]], 100, anchor)
        self.assertEqual(recovered['action'], 'hold')
        self.assertGreater(recovered['stop'], first['stop'])
        self.assertIsNone(recovered['stop_from'])
        hit = follow_position(bars, old + [bars[2]], 100, anchor)
        self.assertEqual(hit['stop'], recovered['stop'])
        self.assertEqual(hit['breached_on'], hit['stop_from'])
        self.assertEqual(hit['basis'], '30-week SMA')

    def test_paper_uses_only_completed_post_fill_lows(self):
        anchor = dict(initial_stop=90)
        partial = follow_position([bar('2025-09-08', low=80)], [], 100, anchor, paper=True, partial_entry=True)
        self.assertEqual(partial['action'], 'hold')
        session = ('2025-09-08', OPEN, OPEN.replace(hour=16, minute=0))
        rows = [dict(timestamp=(OPEN + timedelta(minutes=i)).isoformat(), open=100, low=88, close=99)
                for i in (0, 10, 30)]
        holding = dict(opened_at=OPEN + timedelta(minutes=3))
        check_session(partial, rows, session, OPEN + timedelta(minutes=13), holding)
        self.assertEqual(partial['action'], 'hold')
        check_session(partial, rows, session, OPEN + timedelta(minutes=16), holding)
        self.assertEqual(partial['action'], 'sell')
        self.assertNotIn('modeled_exit', partial)

    def test_paper_fills_obey_cutoff_reentry_and_account(self):
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder)/'state.sqlite3'
            with closing(sqlite3.connect(path)) as db, db:
                db.execute('CREATE TABLE paper_pnl_history(id INTEGER PRIMARY KEY, account_id, symbol, event_time, '
                           'shares, average_cost, fill_id)')
                for i, (account, qty, cost, fill) in enumerate([('live', 2, 100, 1), ('replay', 0, None, 2),
                         ('live', 4, 102, 3), ('live', 0, None, None), ('live', 0, None, 4), ('live', 1, 107, 5)]):
                    db.execute("INSERT INTO paper_pnl_history VALUES(NULL,?,'MU',?,?,?,?)",
                               (account, (OPEN+timedelta(days=i)).isoformat(), qty, cost, fill))
            pos = paper_positions(path, OPEN + timedelta(days=3))['MU']
            self.assertEqual((pos['day'], pos['price'], pos['average_cost']), ('2025-09-08', 100, 102))
            self.assertEqual(paper_positions(path, OPEN + timedelta(days=4)), {})
            self.assertEqual(paper_positions(path, OPEN + timedelta(days=5))['MU']['price'], 107)
            self.assertEqual(InvestorHistory({}, [], [], [], [], []).manage_paper(pos, None)['action'], 'review')

    def test_overview_uses_measured_grade(self):
        qualified = grade_entry(eligible(), dict(confirmed=True, multiple=1.6), [], 1)
        plan = plan_for(qualified)
        plan['daily']['multiple'] = 1.6
        report = dict(entries=[dict(ticker='MU', investor=plan)], market=True)
        for text in ['Long*', '1.60×']:
            self.assertIn(text, verified_overview(['Await weekly confirmation.'], report))
        fresh = dict(phase='early', range_break=True, early_confirmed=True,
                     weekly_confirmed=True, sector_vs_spy_pct=3)
        dual = grade_entry(dict(eligible(), setup='weekly', structure=dict(family='Base breakout'),
                                stage2=fresh), dict(confirmed=True, multiple=2.5), [], 1)
        report['entries'][0]['investor'] = plan_for(dual)
        self.assertIn('exceptional Long', verified_overview(['Wait.'], report))

    def test_overview_does_not_relabel_examples_or_require_weekly_confirmation(self):
        row = dict(ticker='MU', investor=plan_for(eligible()))
        report = dict(entries=[row], market=True)
        self.assertIn('qualified for a daily long', verified_overview(['Await weekly confirmation.'], report))
        stopped = follow_position([bar('2025-09-08', low=80)], [], 100, dict(initial_stop=85))
        row['investor'] = plan_for(dict(choice='wait', reason='Extended.'), stopped)
        result = verified_overview(['Sell the paper position.'], report)
        self.assertIn('simulated long', result)
        self.assertNotIn('paper', result)


class Consistency(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.provider = Provider()
        self.decisions = ClassroomDecisions(Path(directory.name)/'state.sqlite3', self.provider)
        self.chart = ChartCapture.model_validate(dict(capture(), interval='1d', data_mode='live'))
        self.evidence = dict(signal(), investor=plan_for(eligible()),
                             entry_reading=dict(side='long', reason='Daily confirmation.'))

    async def test_model_vote_preserved_and_no_execution(self):
        self.provider.response = answer('wait')
        result = await self.decisions.decide(self.chart, investor_context=self.evidence)
        self.assertEqual((result['answer']['choice'], result['choice']), ('wait', 'long'))
        self.assertFalse(result['model_agrees'])
        self.assertFalse(result['paper_order_eligible'])
        self.assertEqual(result['decision_source'], VERSION)
        self.assertIn('investor_context', result)
        self.assertNotIn('market_evidence', result)

    async def test_no_fabricated_live_context_for_replay_or_stale_chart(self):
        research = AsyncMock(enabled=True)
        self.assertIsNone(await chart_evidence(research, None, self.chart.model_copy(update={'data_mode': 'replay'})))
        stale = self.chart.model_copy(update={'captured_at': OPEN, 'candle_timestamp': OPEN - timedelta(days=8),
                                               'interval': '1m'})
        self.assertIsNone(await chart_evidence(research, None, stale))
        stale = self.chart.model_copy(update={'captured_at': OPEN - timedelta(minutes=1),
                                              'candle_timestamp': OPEN - timedelta(days=8)})
        self.assertIsNone(await chart_evidence(research, None, stale))
        research.cached_rows.assert_not_called()

    async def test_chart_report_and_orchestrator_use_one_signal_offline(self):
        question = 'Should I buy, hold or sell AAPL?'
        self.assertTrue(direct_action(question, 'AAPL'))
        self.assertFalse(direct_action(question, 'MU'))
        self.assertFalse(direct_action('How long was the base?', 'AAPL'))
        with patch('backend.desk_agent.chart_evidence', return_value=self.evidence):
            for agent in ('desk', 'orchestrator'):
                request = DeskAgentRequest(question=question, capture=self.chart, agent=agent,
                                           ticker='AAPL' if agent=='orchestrator' else None,
                                           data_mode='live', conversation_id=uuid4())
                out = await run_desk_agent(request, self.decisions)
                self.assertEqual(out['status'], 'ok')
                self.assertIn(self.evidence['investor']['summary'], out['answer'])
        reference = ReportQuestion(question=question, revision=1, slot=OPEN.isoformat(),
                                   generated_at=OPEN.isoformat(), conversation_id=uuid4())
        result = await answer_question(reference, dict(entries=[dict(ticker='AAPL', investor=self.evidence['investor'])]),
                                       self.decisions)
        self.assertEqual(result['answer'], out['answer'])
        self.assertEqual(self.provider.received, [])


if __name__ == '__main__':
    unittest.main()
