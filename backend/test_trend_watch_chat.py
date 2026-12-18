"""Verify the saved trading decision across text, voice and report summaries offline."""
from copy import deepcopy
import json
import unittest
from unittest.mock import Mock
from uuid import uuid4

from backend.exit_timing import attach_review
from backend.investor import VERSION, summarize
from backend.market_analysis_chat import ReportQuestion, answer_question, report_findings, report_voice_evidence
from backend.market_analysis_guidance import assessment_evidence, directional_wait_reason
from backend.market_analysis_models import overview_for_display, summary_parts, verified_overview
from backend.test_stage2_exit import bar


def snapshot(entry, position=None):
    plan = dict(version=VERSION, as_of='2026-11-18', entry=entry, position=position)
    plan['summary'] = summarize(plan)
    return dict(slot='2026-11-18T16:00:00-05:00', session='2026-11-18', week='2026-11-13',
                market=True, quote=None, analysis=dict(overview_format='takeaway_first'),
                entries=[dict(ticker='MU', status='wait', investor=plan)])


def voice(report):
    return report_voice_evidence(report, [], [])['findings']['ranked_tickers'][0]['investor']


class TrendWatchChatTests(unittest.IsolatedAsyncioTestCase):
    async def test_developing_level_never_grants_an_entry(self):
        for state in ('forming', 'breakout', 'retest'):
            with self.subTest(state=state):
                watch = dict(state=state, as_of='2026-11-13', observed_on='2026-10-30', weeks_elapsed=2,
                             pivot=105, distance_pct=1.5, reason='Watch the $105.00 pivot for confirmation.',
                             breakout_on='2026-11-06' if state == 'retest' else None)
                entry = dict(choice='wait', watch=True, setup_kind='developing', developing=watch,
                             early_watch=103, reason=watch['reason'])
                report = snapshot(entry)
                original = deepcopy(report)
                row = report['entries'][0]
                chart = assessment_evidence(report, row)
                self.assertEqual(chart['entry_reading'], dict(side='wait', reason=watch['reason']))
                self.assertEqual(directional_wait_reason('long', chart), 'investor_entry_unconfirmed')
                self.assertEqual(report_findings(report)['ranked_tickers'][0]['investor'], row['investor'])
                self.assertEqual(json.loads(summary_parts(report)[1]['text'])['investor'], row['investor'])
                spoken = voice(report)
                self.assertEqual((spoken['entry'], spoken['watch'], spoken['developing']), ('wait', 105, watch))
                self.assertIn('Watch $105.00', overview_for_display(report))
                self.assertNotIn('Long', verified_overview(['Long.'], report))
                query = ReportQuestion(question='Should I buy MU or wait?', revision=1, slot=report['slot'],
                                       generated_at=report['slot'], conversation_id=uuid4())
                decisions = Mock()
                answer = await answer_question(query, report, decisions)
                self.assertIn(row['investor']['summary'], answer['answer'])
                decisions.save_chat_turn.assert_called_once()
                self.assertEqual(report, original)

    def test_hold_and_safety_exit_survive_voice_and_overview(self):
        for price, action, lead in [(108, 'hold', 'Hold'), (100, 'exit', 'Exit')]:
            with self.subTest(action=action):
                bars = [bar(i, 100 if i < 180 else 110) for i in range(201)] + [bar(201, price)]
                position = dict(source='example', action='hold', entry_date='0200', entry_price=110, stop=95)
                attach_review(position, bars)
                report = snapshot(dict(choice='wait', reason='No new entry.'), position)
                spoken = voice(report)['position']['trader']
                self.assertEqual(spoken['action'], action)
                self.assertEqual(spoken['trend'], 'up')
                self.assertEqual(spoken['remaining'], 1)
                self.assertEqual(spoken['summary'], position['trader']['summary'])
                self.assertIn(lead, overview_for_display(report))
                self.assertIn(lead, verified_overview(['Ignore the plan.'], report))

    def test_saved_setup_kind_and_grade_remain_distinct(self):
        for kind, label, grade, display in (
            ('base', 'Stage 2 base breakout', 'exceptional', 'exceptional Long'),
            ('continuation', 'Stage 2 continuation', 'ordinary', 'Long'),
            ('retest', 'Breakout retest', 'ordinary', 'Long'),
            ('extended', 'Extended move', 'qualified', 'Long*'),
        ):
            with self.subTest(kind=kind):
                entry = dict(choice='long', grade=grade, setup='weekly', setup_kind=kind, setup_label=label,
                             reason='In range.', risk_pct=8, initial_stop=92, pivot=100, max_entry=105)
                if kind == 'extended':
                    entry['caveat'] = 'Extended after an earlier advance.'
                report = snapshot(entry)
                result = verified_overview(['Wait.'], report)
                self.assertIn(display, result)
                self.assertIn(label, result)
                spoken = voice(report)
                self.assertEqual((spoken['grade'], spoken['setup_kind'], spoken['setup_label']), (grade, kind, label))
                if kind == 'extended':
                    self.assertIn(entry['caveat'], result)
                    self.assertEqual(spoken['caveat'], entry['caveat'])

    def test_archived_trader_action_is_preserved_without_inventing_a_trend(self):
        trader = dict(action='reduce', fresh=['20'], summary='Trim half at the next open.')
        position = dict(source='example', action='hold', entry_date='2026-10-28', entry_price=100,
                        stop=91, trader=trader)
        report = snapshot(dict(choice='wait', reason='No new entry.'), position)
        report['entries'][0]['investor']['version'] = 'weinstein-investor-v19'
        original = deepcopy(report)
        spoken = voice(report)
        self.assertEqual(spoken['version'], 'weinstein-investor-v19')
        self.assertNotIn('trend', spoken['position']['trader'])
        self.assertEqual(spoken['position']['trader']['action'], 'reduce')
        self.assertIn(trader['summary'], verified_overview(['Hold.'], report))
        self.assertEqual(report, original)
