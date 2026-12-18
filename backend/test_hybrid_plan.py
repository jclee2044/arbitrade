"""Position-management and new-entry decisions stay separate across all report views."""
from unittest import TestCase
from backend.investor import older_resistance, completed_hybrid, grade_entry
from backend.investor_context import direct_action, DIRECTION
from backend.test_stage2_exit import bar
from backend.test_trend_watch_chat import snapshot, voice
from backend.market_analysis_models import overview_for_display


class HybridPlanTests(TestCase):
    def test_longer_resistance_is_dated_and_requires_a_closed_week(self):
        weeks = [dict(high=100, low=91, close=99, date=str(i)) for i in range(53)]
        weeks[12]['high'] = 103
        weeks[31]['high'] = 101
        weeks[-1].update(high=106, close=105)
        self.assertIsNone(older_resistance(weeks, '53'))
        self.assertIsNone(older_resistance(weeks[-26:], '52'))
        for price, span, pivot in [(105, 52, 103), (102, 26, 101)]:
            weeks[-1]['close'] = price
            review = older_resistance(weeks, '52')
            self.assertEqual((review['span'], review['pivot'], review['recent']), (span, pivot, 100))
        weeks[-1].update(high=110, close=109)
        self.assertIsNone(older_resistance(weeks, '52'))
        weeks[-1]['close'] = 101
        self.assertIsNone(older_resistance(weeks, '52'))

    def test_fading_close_downgrades_even_an_otherwise_exceptional_setup(self):
        wave = dict(phase='early', range_break=True, early_confirmed=True, weekly_confirmed=True,
                    sector_vs_spy_pct=3, swing={})
        plan = dict(choice='long', setup='weekly', pivot=100, stage2=wave,
                    structure=dict(family='Base breakout'))
        row = dict(date='2026-01-02', open=103, close=101, high=104, low=100)
        out = grade_entry(plan, dict(confirmed=True, multiple=2.3), [row], 3)
        self.assertEqual((out['choice'], out['grade'], out['pivot']), ('long', 'qualified', 100))
        self.assertIn('midpoint', out['caveat'])
        self.assertNotIn('caveat', plan)
        self.assertEqual(grade_entry(dict(choice='wait'), None, [row], None), dict(choice='wait'))

    def test_stop_comparison_accounts_for_half_sale_and_never_invents_a_paper_fill(self):
        bars = [bar(i, 100 if i < 140 else 110) for i in range(201)]
        bars.extend([bar(201, 108), bar(202, 107), bar(203, 94)])
        pos = dict(source='example', action='sell', entry_price=110, entry_date='0200',
                   breached_on='0203', stop=95, modeled_exit=94)
        self.assertIsNone(completed_hybrid(pos, bars[:-1]))
        self.assertIsNone(completed_hybrid(dict(pos, source='paper'), bars))
        result = completed_hybrid(pos, bars)
        self.assertEqual([f['fraction'] for f in result['fills']], [.5, .5])
        self.assertAlmostEqual(result['net_pct'], 100*((107+94)*.5*.999/(110*1.001)-1))

    def test_repurchase_is_position_specific_in_summary_and_voice(self):
        position = dict(source='example', action='hold', entry_price=110, entry_date='2026-01-02',
                        stop=95, trader=dict(rule='hybrid', trend='mixed', action='restore', fresh=['recovery'],
                        remaining=.5, restored=False, summary='Recovery confirmed. Restore up to the trimmed half.'))
        report = snapshot(dict(choice='wait', reason='No new entry.'), position)
        spoken = voice(report)
        self.assertEqual(spoken['entry'], 'wait')
        self.assertEqual(spoken['position']['trader']['action'], 'restore')
        self.assertIn('Restore up to', overview_for_display(report))
        for text in ('Should I buy back MU?', 'Should I rebuy MU?', 'Trim MU?'):
            self.assertTrue(DIRECTION.search(text) and direct_action(text, 'MU'))
