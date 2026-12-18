"""Conversation, evidence ownership and fallback contracts on the Live desk."""
import os
import json
import sqlite3
from contextlib import closing
from pathlib import Path
import tempfile
import unittest
from unittest.mock import AsyncMock, patch
from uuid import uuid4

from pydantic import ValidationError

from backend import desk_orchestrator as router
from backend.classroom_decisions import ClassroomDecisions
from backend.desk_agent import DeskAgentRequest, run_desk_agent, build_desk_agent
from backend.stock_news import stock_news
from backend.stock_research_agent import build_stock_research_agent, stock_filings
from backend.test_classroom_decisions import Provider, capture
from backend.test_desk_agent import ControlledModel
from backend.voice import VoiceOffer, configuration


def assignment(role, question, ticker=None):
    return router.Assignment(specialist=role, question=question, ticker=ticker)


class DeskOrchestratorTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.decisions = ClassroomDecisions(Path(directory.name) / 'state.sqlite3', Provider())
        self.cid = uuid4()

    def request(self, question, **fields):
        return DeskAgentRequest(agent='orchestrator', ticker='AAPL', data_mode='live',
                                conversation_id=self.cid, question=question, **fields)

    async def test_transient_planner_failure_retries_before_saving_one_followup(self):
        import httpx2
        from backend.openai_usage import async_client

        scope = json.dumps([str(self.cid), 'orchestrator'])
        self.decisions.save_chat_turn(scope, '', 'Read the IBM chart', 'IBM chart reviewed.', live_chat=True)
        requests = []

        def provider(request):
            requests.append(json.loads(request.content)['input'])
            if len(requests) == 1:
                return httpx2.Response(503, json={'error': {'message': 'Temporarily unavailable'}})
            return httpx2.Response(200, json={'id': 'fixture', 'object': 'response', 'status': 'completed',
                'output': [{'id': 'reply', 'type': 'message', 'role': 'assistant', 'status': 'completed',
                            'content': [{'type': 'output_text', 'annotations': [], 'text': json.dumps({
                                'tasks': [], 'clarification': 'What would you like to check on IBM?'})}]}]})

        def client(feature, stage, **options):
            return async_client(feature, stage, api_key='offline-placeholder', base_url='https://example.test/v1',
                                transport=httpx2.MockTransport(provider), **options)

        with patch('backend.desk_orchestrator.async_client', side_effect=client):
            reply = await run_desk_agent(self.request('What about the volume?'), self.decisions)
        self.assertEqual(reply['answer'], 'What would you like to check on IBM?')
        self.assertEqual(len(requests), 2)
        self.assertEqual(requests[0], requests[1])
        self.assertIn('IBM chart reviewed.', [row['content'] for row in requests[1]])
        history = self.decisions.recent_chat_messages(scope, '')
        self.assertEqual([row['content'] for row in history].count('What about the volume?'), 1)

    async def test_short_test_messages_use_the_planner(self):
        with patch.object(router, 'plan_turn', return_value=router.Plan(
                tasks=[], clarification='Ready to help with your chart.')) as plan:
            for question in ('Test.', 'Testing!', 'test message'):
                request = self.request(question)
                reply = await run_desk_agent(request, self.decisions)
                self.assertEqual(plan.await_args.args[0], request)
                self.assertEqual(reply['answer'], 'Ready to help with your chart.')
                self.assertEqual(reply['activity']['specialists'], [])
        self.assertEqual(plan.await_count, 3)

    async def test_unclear_plans_keep_the_thread_usable(self):
        with patch.object(router, 'plan_turn', new_callable=AsyncMock) as plan:
            for tasks, clarification, expected in [
                ([], ' ', 'What would you like me to check?'),
                ([assignment('desk', 'Read the chart', 'IBM')], 'Which chart?', 'Which chart?'),
            ]:
                plan.return_value = router.Plan(tasks=tasks, clarification=clarification)
                reply = await run_desk_agent(self.request('What now?'), self.decisions)
                self.assertEqual((reply['status'], reply['answer']), ('ok', expected))
                self.assertEqual(reply['activity']['specialists'], [])
            plan.return_value = None
            reply = await run_desk_agent(self.request('What now?'), self.decisions)
            self.assertEqual(reply['error_code'], 'routing_unavailable')

    async def test_weekly_memory_expires_at_the_boundary_and_preserves_other_scopes(self):
        with patch.object(stock_filings, 'get', return_value=dict(status='empty', ticker='AAPL', sources=[])):
            await run_desk_agent(self.request('/check-earnings AAPL'), self.decisions)
        scope = json.dumps([str(self.cid), 'orchestrator'])
        self.decisions.save_chat_turn('report', '', 'Report question', 'Report answer')
        with closing(sqlite3.connect(self.decisions.path)) as db, db:
            remaining, = db.execute('SELECT expires_at-unixepoch() FROM desk_chat_turns WHERE scope=?', (scope,)).fetchone()
            self.assertLessEqual(604798, remaining)
            self.assertLessEqual(remaining, 604800)
            db.execute('UPDATE desk_chat_turns SET expires_at=unixepoch() WHERE scope=?', (scope,))
        self.assertEqual(self.decisions.recent_chat_messages(scope, ''), [])
        self.decisions.save_chat_turn(scope, '', 'Fresh question', 'Fresh answer', live_chat=True)
        self.assertEqual(len(self.decisions.recent_chat_messages(scope, '')), 2)
        with closing(sqlite3.connect(self.decisions.path)) as db:
            self.assertEqual(db.execute('SELECT COUNT(*) FROM desk_chat_turns').fetchone()[0], 2)
            self.assertIsNone(db.execute("SELECT expires_at FROM desk_chat_turns WHERE scope='report'").fetchone()[0])

    def test_legacy_chat_storage_migrates_without_rewriting_undated_turns(self):
        path = self.decisions.path.with_name('legacy.sqlite3')
        with closing(sqlite3.connect(path)) as db, db:
            db.execute('CREATE TABLE desk_chat_turns(scope TEXT, chart_time TEXT, question TEXT, answer TEXT)')
            db.execute("INSERT INTO desk_chat_turns VALUES ('old','','Original question','Original answer')")
        migrated = ClassroomDecisions(path, Provider())
        self.assertEqual(migrated.recent_chat_messages('old', '')[-1]['content'], 'Original answer')

    async def test_fixed_earnings_from_chart_thread_and_followup_context(self):
        with patch.object(router, 'plan_turn', new_callable=AsyncMock) as plan, patch.object(
            router.check_earnings_skill, 'run', return_value=('MSFT quarter ended June 30.', dict(ticker='MSFT', status='ok'))
        ):
            reply = await run_desk_agent(self.request('/CHECK-EARNINGS MSFT', preferred_agent='desk'), self.decisions)
            self.assertEqual(reply['contributors'][0]['specialist'], 'Company Reporter')
            self.assertEqual(reply['contributors'][0]['ticker'], 'MSFT')
            plan.assert_not_awaited()
            plan.return_value = router.Plan(tasks=[], clarification='Do you mean the earnings or the chart?')
            reply = await run_desk_agent(self.request('Any update?'), self.decisions)
            self.assertEqual(reply['contributors'], [])
            self.assertEqual(reply['activity']['routing'], 'clarification')
            self.assertEqual(reply['activity']['specialists'], [])
            self.assertIn('June 30', plan.await_args.args[1][-1]['content'])
            self.assertIn('MSFT', plan.await_args.args[1][-1]['content'])
            fresh = self.request('Any update?').model_copy(update={'conversation_id': uuid4()})
            await run_desk_agent(fresh, self.decisions)
            self.assertEqual(plan.await_args.args[1], [])

    async def test_chart_command_from_reporter_and_missing_chart(self):
        model = ControlledModel([('assess_visible_chart', {})])
        with patch.object(router, 'plan_turn', side_effect=AssertionError), patch.dict(
                os.environ, OPENAI_API_KEY='offline-placeholder'), patch(
                'backend.desk_agent.build_desk_agent', return_value=build_desk_agent(model)):
            reply = await run_desk_agent(self.request('/assess-chart', preferred_agent='stock_research',
                                                     capture=capture()), self.decisions)
            self.assertEqual(reply['contributors'][0]['specialist'], 'Chart Evaluator')
            self.assertEqual(reply['tool_results'][0]['result']['status'], 'valid')
            branch, = reply['activity']['specialists']
            self.assertTrue(branch['called'])
            call, = branch['tools']
            self.assertEqual((call['name'], call['status']), ('assess_visible_chart', 'valid'))
            self.assertLessEqual(call['elapsed_ms'], reply['activity']['elapsed_ms'])
            missing = await run_desk_agent(self.request('/assess-chart'), self.decisions)
            self.assertIn('Open the chart', missing['answer'])
            self.assertEqual(missing['tool_results'], [])
            skipped, = missing['activity']['specialists']
            self.assertEqual((skipped['called'], skipped['status'], skipped['tools']), (False, 'needs_chart', []))

    async def test_mixed_partial_result_and_synthesis_failure(self):
        plan = router.Plan(tasks=[assignment('stock_research', 'What did MSFT report?', 'MSFT'),
                                  assignment('trade_strategist', 'Explain Weinstein.')], clarification=None)
        async def child(request, *_args, **_kwargs):
            self.assertIsNone(request.capture)
            if request.agent == 'stock_research':
                self.assertEqual(request.ticker, 'MSFT')
                raise RuntimeError('fixture adapter failure')
            self.assertIsNone(request.ticker)
            return dict(status='ok', answer='Weinstein uses weekly charts. [1]', citations=[{'number': 1}])
        with patch.object(router, 'plan_turn', return_value=plan), patch.object(router, 'combine', side_effect=TimeoutError), patch(
                'backend.desk_agent.run_desk_agent', side_effect=child):
            result = await router.run_orchestrator(self.request('Compare', capture=capture()), self.decisions, None)
        self.assertEqual([part['status'] for part in result['contributors']], ['unavailable', 'ok'])
        self.assertIn('weekly charts', result['answer'])
        self.assertIn('could not complete', result['answer'])
        self.assertEqual(result['citations'], [{'number': 1}])
        self.assertEqual(result['activity']['synthesis']['status'], 'fallback')
        self.assertEqual([branch['status'] for branch in result['activity']['specialists']], ['unavailable', 'ok'])

    async def test_mixed_activity_owns_each_call_including_repeats_and_failures(self):
        plan = router.Plan(tasks=[assignment('desk', 'Check the rules', 'AAPL'),
                                  assignment('stock_research', 'Private assignment text', 'MSFT'),
                                  assignment('trade_strategist', 'Search the library')], clarification=None)
        reporter = ControlledModel([('get_company_news', {}), ('get_reported_earnings', {}), ('get_company_news', {})])
        chart = ControlledModel([('lookup_trading_rules', {})])
        with patch.dict(os.environ, OPENAI_API_KEY='offline-placeholder'), patch.object(router, 'plan_turn', return_value=plan), patch.object(
            router, 'combine', return_value='Combined answer'
        ), patch('backend.desk_agent.build_stock_research_agent', return_value=build_stock_research_agent(reporter)), patch(
            'backend.desk_agent.build_desk_agent', return_value=build_desk_agent(chart)
        ), patch.object(stock_filings, 'get', side_effect=RuntimeError('private provider detail')), patch.object(
            stock_news, 'get', return_value=dict(status='empty', ticker='MSFT', sources=[])
        ), patch('backend.trade_strategist.retrieve', return_value=([], {})):
            result = await run_desk_agent(self.request('Mixed question'), self.decisions)
        activity = result['activity']
        chart, company, strategy = activity['specialists']
        self.assertEqual(activity['routing'], 'question')
        self.assertEqual(activity['synthesis']['status'], 'combined')
        self.assertEqual([call['name'] for call in chart['tools']], ['lookup_trading_rules'])
        self.assertCountEqual([(call['name'], call['status']) for call in company['tools']],
                              [('get_company_news', 'empty'), ('get_company_news', 'empty'), ('get_reported_earnings', 'tool_error')])
        self.assertEqual([(call['name'], call['status']) for call in strategy['tools']], [('search_trading_library', 'empty')])
        for branch in activity['specialists']:
            self.assertTrue(branch['called'])
            for call in branch['tools']:
                self.assertLessEqual(set(call), {'name', 'status', 'ticker', 'elapsed_ms'})
                self.assertLessEqual(0, call['elapsed_ms'])
                self.assertLessEqual(call['elapsed_ms'], activity['elapsed_ms'])
        self.assertNotIn('private', json.dumps(activity).lower())

    async def test_fixed_lookup_validation_failure_and_routing_timeout(self):
        with patch.object(stock_filings, 'get', side_effect=RuntimeError('fixture')):
            failed = await run_desk_agent(self.request('/check-earnings MSFT'), self.decisions)
            invalid = await run_desk_agent(self.request('/check-earnings bad ticker'), self.decisions)
        self.assertEqual(failed['activity']['specialists'][0]['tools'][0]['status'], 'failed')
        self.assertEqual(failed['activity']['specialists'][0]['ticker'], 'MSFT')
        self.assertEqual(invalid['activity']['specialists'][0]['tools'], [])
        self.assertIsNone(invalid['activity']['specialists'][0]['ticker'])
        with patch.object(router, 'plan_turn', side_effect=TimeoutError):
            unrouted = await run_desk_agent(self.request('Read my chart'), self.decisions)
        self.assertEqual(unrouted['activity']['routing'], 'unavailable')
        self.assertEqual(unrouted['activity']['specialists'], [])

    async def test_offscreen_ticker_uses_requested_instrument_and_capture_cutoff(self):
        plan = router.Plan(tasks=[assignment('desk', 'Read the MSFT chart', 'MSFT')], clarification=None)
        with patch.object(router, 'plan_turn', return_value=plan), patch('backend.desk_agent.run_desk_agent',
                new_callable=AsyncMock, return_value=dict(status='ok', answer='MSFT chart', tool_results=[])) as child:
            await router.run_orchestrator(self.request('Did its breakout hold?', capture=capture()), self.decisions, None)
        self.assertIsNone(child.await_args.args[0].capture)
        self.assertEqual(child.await_args.kwargs['inspection_ticker'], 'MSFT')
        self.assertEqual(child.await_args.kwargs['inspection_cutoff'], self.request('Read', capture=capture()).capture.captured_at)

    async def test_compact_style_applies_to_the_agent_writing_the_orchestrator_answer(self):
        chart = assignment('desk', 'Read the chart', 'MSFT')
        company = assignment('stock_research', 'What did MSFT report?', 'MSFT')
        for preferred in (None, 'desk'):
            for tasks in ([chart], [chart, company]):
                with self.subTest(preferred=preferred, tasks=len(tasks)), patch.object(
                    router, 'plan_turn', return_value=router.Plan(tasks=tasks, clarification=None)
                ), patch('backend.desk_agent.run_desk_agent', return_value=dict(status='ok', answer='Finding')) as child, patch.object(
                    router, 'combine', return_value='Summary'
                ) as combine:
                    result = await router.run_orchestrator(self.request('Check', preferred_agent=preferred), self.decisions, None)
                    self.assertEqual([call.kwargs['compact_reply'] for call in child.await_args_list],
                                     [preferred is None and len(tasks) == 1] * len(tasks))
                    if len(tasks) == 1:
                        combine.assert_not_awaited()
                        self.assertEqual(result['answer'], 'Finding')
                    else:
                        combine.assert_awaited_once_with('Check', result['contributors'], compact=preferred is None)
                        self.assertEqual(result['answer'], 'Summary')

    def test_api_scope_and_voice_tool(self):
        for override in [dict(data_mode='replay'), dict(decision_id=uuid4()), dict(ticker='bad symbol'),
                         dict(ticker='MSFT', capture=capture()), dict(capture={**capture(), 'data_mode': 'replay'})]:
            with self.subTest(override=list(override)), self.assertRaises(ValidationError):
                DeskAgentRequest(**(dict(agent='orchestrator', ticker='AAPL', data_mode='live', question='Read') | override))
        offer = VoiceOffer(sdp='test', orchestrator={'ticker': 'AMD'})
        config = configuration(None, orchestrator=offer.orchestrator)
        self.assertEqual([tool['name'] for tool in config['delegation']['responses']['tools']], ['ask_desk'])
        manual = configuration(None, strategist=True, allow_handoff=True)
        self.assertEqual([tool['name'] for tool in manual['delegation']['responses']['tools']],
                         ['ask_trade_strategist', 'ask_desk'])
        for session in (config, manual):
            for name in router.LABELS.values():
                self.assertIn(f'the {name}'.lower(), session['instructions'].lower())
            self.assertIn('agents actually consulted', session['instructions'])
            analyst = session['delegation']['responses']
            self.assertIn('names from the specialists list', analyst['instructions'])
            for instructions in (session['instructions'], analyst['instructions']):
                self.assertIn('“the” before every agent name, including each name in a list', instructions)
            self.assertNotIn('the desk', analyst['tools'][-1]['description'].lower())
        with self.assertRaises(ValidationError):
            VoiceOffer(sdp='test', decision_id='saved', allow_handoff=True)
        with self.assertRaises(ValidationError):
            VoiceOffer(sdp='test', orchestrator={'ticker': 'AMD'}, strategist=True)
