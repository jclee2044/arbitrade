"""Decision and presentation regressions for fresh reports."""
from unittest import TestCase

from backend.exit_timing import attach_review
from backend.investor import grade_entry, review_wave
from backend.test_stage2_exit import bar


class StageTwoPlanTests(TestCase):
    def setUp(self):
        self.plan = dict(choice='long', setup='weekly', pivot=100, structure=dict(family='Base breakout'))
        self.wave = dict(phase='early', pivot=100, max_entry=104, reset='2024-01-04',
                         swing=dict(event=None), weekly_confirmed=True, range_break=True,
                         peak_share=.41, sector_vs_spy_pct=3, above_30w_pct=5, above_50d_pct=4,
                         early_confirmed=True, early_volume_wait=False, overhead=0, reason='Test break.')

    def grade(self, **changes):
        plan = review_wave(self.plan.copy(), dict(self.wave, **changes), 102)
        return grade_entry(plan, dict(confirmed=True, multiple=2.3), [], 1)

    def test_grade_requires_a_fresh_confirmed_base(self):
        self.assertEqual(self.grade()['grade'], 'exceptional')
        self.assertEqual(self.grade()['setup_kind'], 'base')
        self.assertEqual(self.grade(phase='extended')['setup_kind'], 'extended')
        self.assertEqual(self.grade(phase='extended')['grade'], 'qualified')
        self.assertEqual(self.grade(weekly_confirmed=False)['grade'], 'ordinary')
        self.assertEqual(self.grade(phase='weak')['choice'], 'wait')
        self.assertEqual(self.grade(sector_vs_spy_pct=-2)['grade'], 'qualified')
        self.assertEqual(self.grade(peak_share=.61)['grade'], 'qualified')
        self.plan['structure']['family'] = 'Continuation breakout'
        self.assertEqual(self.grade()['grade'], 'ordinary')
        self.assertEqual(self.grade()['setup_kind'], 'continuation')
        self.plan['setup'] = 'retest'
        self.assertEqual(self.grade()['setup_kind'], 'retest')

    def test_watch_cannot_upgrade_wait_or_escape_cap(self):
        plan = dict(choice='wait', reason='Other entry checks failed.')
        self.assertNotIn('early_watch', review_wave(plan.copy(), self.wave, 104.01))
        self.assertNotIn('early_watch', review_wave(plan.copy(), self.wave, 99.99))
        watch = review_wave(plan.copy(), self.wave, 102)
        self.assertEqual((watch['choice'], watch['early_watch']), ('wait', 100))

    def test_intraday_review_never_reschedules_an_open(self):
        held = dict(action='hold', entry_date='0200', stop=98, source='paper')
        bars = [bar(i, 100 if i < 140 else 110) for i in range(201)] + [bar(201, 108)]
        attach_review(held, bars, '0202')
        self.assertEqual(held['trader']['action'], 'review')
        self.assertIn('0202 open', held['trader']['summary'])
        self.assertNotIn('at the next open', held['trader']['summary'])
        self.assertFalse(held['trader']['fills'])

    def test_later_200_break_exits_only_the_remaining_core(self):
        held = dict(action='hold', entry_date='0200', stop=90, source='example')
        bars = [bar(i, 100 if i < 140 else 110) for i in range(201)]
        attach_review(held, bars + [bar(201, 108), bar(202, 108), bar(203, 99)])
        review = held['trader']
        self.assertIn('200', review['fresh'])
        self.assertEqual((review['action'], review['remaining']), ('exit', .5))
        self.assertEqual(len(review['fills']), 1)
        self.assertEqual((review['pending']['reason'], review['pending']['fraction']), ('200', .5))
        attach_review(held, bars + [bar(201, 108), bar(202, 108), bar(203, 99)], rule='trend')
        self.assertEqual(held['trader']['action'], 'closed')
        self.assertIsNone(held['trader']['pending'])
