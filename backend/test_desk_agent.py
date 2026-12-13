"""Exercise the real Agents SDK runner against a controlled model and Decisions provider."""
import json
import os
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch
from uuid import uuid4

from backend import chart_assessment_skill
from backend.classroom_decisions import ChartCapture, ClassroomDecisions
from backend.decision_provider import ProviderFailure, STRATEGY_RULES
from backend.desk_agent import DeskAgentRequest, build_desk_agent, build_paper_agent, run_desk_agent
from backend.stock_research_agent import build_stock_research_agent
from backend.test_classroom_decisions import Provider, capture
from backend.trading_guidance import TRADING_GUIDANCE
from scripts.swing_knowledge import search

try:
    from agents import Model, ModelResponse, Usage
    from openai.types.responses import ResponseFunctionToolCall, ResponseOutputMessage, ResponseOutputText
except ModuleNotFoundError as error:
    if error.name not in {'agents', 'openai'}:
        raise
    raise unittest.SkipTest('Requires backend/requirements-openai.txt') from error


class ControlledModel(Model):
    def __init__(self, calls):
        self.calls = calls
        self.inputs = []

    async def get_response(self, system_instructions, input, model_settings, tools, output_schema,
                           handoffs, tracing, **kwargs):
        self.inputs.append(input)
        if self.calls and len(self.inputs) == 1:
            output = [
                ResponseFunctionToolCall(name=name, type='function_call',
                                         call_id=f'call_{index}', arguments=json.dumps(args))
                for index, (name, args) in enumerate(self.calls)
            ]
        else:
            output = [ResponseOutputMessage(
                id='msg_controlled', type='message', role='assistant', status='completed',
                content=[ResponseOutputText(type='output_text', text='Controlled answer', annotations=[])],
            )]
        return ModelResponse(output=output, usage=Usage(), response_id=None)

    def stream_response(self, *args, **kwargs):
        raise AssertionError('The desk agent should use the nonstreaming runner')


class DeskAgentTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.provider = Provider()
        self.decisions = ClassroomDecisions(Path(directory.name) / 'state.sqlite3', self.provider)

    async def test_assess_chart_uses_the_saved_prompt_and_calls_the_assessment(self):
        prompt = 'Explain the nearest verified support level.'
        model = ControlledModel([('assess_visible_chart', {})])
        with patch.object(model, 'get_response', wraps=model.get_response) as response, patch.dict(
            os.environ, {'OPENAI_API_KEY': 'offline-placeholder'}
        ), patch('backend.desk_agent.build_desk_agent', return_value=build_desk_agent(model)):
            self.assertEqual(chart_assessment_skill.load_prompt(self.decisions.path), chart_assessment_skill.PROMPT)
            chart_assessment_skill.save_prompt(self.decisions.path, prompt)
            result = await run_desk_agent(DeskAgentRequest(question='/assess-chart', capture=capture()), self.decisions)
        self.assertEqual(result['status'], 'ok')
        self.assertEqual([tool['name'] for tool in result['tool_results']], ['assess_visible_chart'])
        args, kwargs = response.await_args_list[0]
        self.assertIn(prompt, kwargs.get('system_instructions', args[0] if args else ''))
        self.assertEqual(len(self.provider.received), 1)

    async def test_deleted_assessment_skill_skips_the_assessment(self):
        chart_assessment_skill.delete_prompt(self.decisions.path)
        result = await run_desk_agent(DeskAgentRequest(question='/assess-chart', capture=capture()), self.decisions)
        self.assertIn('Add /assess-chart in Skills', result['answer'])
        self.assertEqual(result['tool_results'], [])
        self.assertEqual(self.provider.received, [])

    async def test_live_chat_uses_session_context_after_close(self):
        model = ControlledModel([])
        request = DeskAgentRequest(question='Read the chart', data_mode='live', capture=dict(
            capture(), captured_at='2026-11-12T21:15:00Z', candle_timestamp='2026-11-12T20:59:00Z'))
        with patch.dict(os.environ, {'OPENAI_API_KEY': 'offline-placeholder'}), patch(
            'backend.desk_agent.build_desk_agent', return_value=build_desk_agent(model)
        ):
            result = await run_desk_agent(request, self.decisions)
        self.assertEqual(result['status'], 'ok')
        message = model.inputs[0][-2]['content'][0]['text']
        context = json.loads(message[message.index('{'):])
        self.assertEqual(context['market_status'], 'closed')
        self.assertFalse(context['is_stale'])

    async def run_controlled(self, calls, chart=None):
        model = ControlledModel(calls)
        request = DeskAgentRequest(question='Explain the rules and assess the chart.', capture=chart)
        with patch.dict(os.environ, {'OPENAI_API_KEY': 'offline-placeholder'}), patch(
            'backend.desk_agent.build_desk_agent', return_value=build_desk_agent(model)
        ):
            result = await run_desk_agent(request, self.decisions)
        self.assertEqual(result['status'], 'ok')
        self.assertEqual(result['answer'], 'Controlled answer')
        self.assertNotIn('data:image', json.dumps(model.inputs))
        return result['tool_results']

    def test_tool_contract(self):
        rules, chart, reader = build_desk_agent().tools
        self.assertEqual(reader.name, 'inspect_chart')
        self.assertEqual(rules.name, 'lookup_trading_rules')
        self.assertIn('Read and explain', rules.description)
        self.assertEqual(rules.params_json_schema['required'], ['topic'])
        self.assertEqual(rules.params_json_schema['properties']['topic']['type'], 'string')
        self.assertEqual(set(rules.params_json_schema['properties']), {'topic'})
        self.assertEqual(chart.name, 'assess_visible_chart')
        self.assertIn('Request a new Decision API assessment', chart.description)
        self.assertIn('browser snapshot', chart.description)
        self.assertEqual(chart.params_json_schema['properties'], {})
        self.assertEqual(chart.params_json_schema['required'], [])
        for tool in (rules, chart):
            self.assertFalse(tool.params_json_schema['additionalProperties'])

    async def test_stock_research_tools_are_isolated_and_return_partial_sources(self):
        conversation = uuid4()
        self.decisions.save_chat_turn(json.dumps([str(conversation), 'live', None, None, None]), '', 'Desk only', 'Hidden')
        model = ControlledModel([('get_company_news', {'ticker': None, 'days': 7}),
                                 ('get_reported_earnings', {'ticker': 'MSFT'})])
        agent = build_stock_research_agent(model)
        self.assertEqual([tool.name for tool in agent.tools], ['get_company_news', 'get_reported_earnings'])
        with patch.dict(os.environ, {'OPENAI_API_KEY': 'offline-placeholder'}), patch(
            'backend.desk_agent.build_stock_research_agent', return_value=agent
        ), patch('backend.stock_research_agent.company_news.get', return_value={'status': 'unavailable'}) as news, patch(
            'backend.stock_research_agent.stock_filings.get', return_value={'status': 'ok', 'ticker': 'MSFT'}
        ) as filings:
            result = await run_desk_agent(DeskAgentRequest(question='Company news and MSFT results',
                agent='stock_research', ticker='aapl', data_mode='live', conversation_id=conversation), self.decisions)
        self.assertEqual(result['status'], 'ok')
        self.assertEqual({tool['name']: tool['result']['status'] for tool in result['tool_results']},
                         {'get_company_news': 'unavailable', 'get_reported_earnings': 'ok'})
        news.assert_called_once_with('AAPL', 7, None)
        filings.assert_called_once_with('MSFT')
        self.assertNotIn('Desk only', json.dumps(model.inputs))
        self.assertEqual(len(self.decisions.recent_chat_messages(json.dumps([str(conversation), 'stock_research']), '')), 2)
        self.assertEqual(self.provider.received, [])

    def test_stock_research_requires_live_ticker_without_chart_or_decision(self):
        for updates in ({'data_mode': 'replay'}, {'ticker': None}, {'decision_id': uuid4()},
                        {'capture': capture()}, {'agent': 'unregistered'}):
            with self.subTest(updates=updates.keys()), self.assertRaises(ValueError):
                DeskAgentRequest(**(dict(question='News', data_mode='live', ticker='AAPL', agent='stock_research') | updates))

    async def test_runner_returns_original_results_and_reuses_each_request_capture(self):
        chart = capture()
        calls = [('lookup_trading_rules', {'topic': 'overnight gap'}),
                 ('assess_visible_chart', {}), ('assess_visible_chart', {})]
        results = await self.run_controlled(calls, chart)
        by_tool = {entry['name']: entry['result'] for entry in results}
        self.assertEqual(by_tool['lookup_trading_rules']['paper_strategy_rules'], STRATEGY_RULES)
        self.assertEqual(by_tool['lookup_trading_rules']['lessons'], search('overnight gap'))
        decision = by_tool['assess_visible_chart']
        self.assertEqual(decision, self.decisions.get(decision['id']))
        self.assertFalse(decision['paper_order_eligible'])
        self.assertEqual(len(self.provider.received), 1)
        self.assertEqual(self.provider.received[0]['input'][0]['content'][-1]['image_url'], chart['image'])
        self.assertEqual(sum(entry['result'] == decision for entry in results), 2)

    async def test_chart_command_returns_image_to_parent_and_measurements_to_audit(self):
        req = dict(ticker='TTWO', timeframe='30m', focus='Compare price with the daily average', indicators=[
            dict(kind='sma', timeframe='1d', window=200),
            dict(kind='relative_strength', timeframe='chart', window=None)])
        model = ControlledModel([('inspect_chart', req)])
        chart = capture()
        request = DeskAgentRequest(question='Get the half-hour chart', capture=chart, data_mode='live')
        reading = dict(status='ok', ticker='TTWO', timeframe='30m', image_url=chart['image'])
        with patch.dict(os.environ, {'OPENAI_API_KEY': 'offline-placeholder'}), patch(
                'backend.desk_agent.build_desk_agent', return_value=build_desk_agent(model)), patch(
                'backend.desk_agent.read_chart', return_value=reading) as reader:
            result = await run_desk_agent(request, self.decisions)
        self.assertEqual(reader.await_args.args[0].model_dump(), req | dict(start_date=None, end_date=None, bar_count=None))
        self.assertEqual(result['status'], 'ok')
        facts = result['tool_results'][0]['result']
        self.assertEqual(facts, dict(status='ok', ticker='TTWO', timeframe='30m'))
        output = next(item['output'] for item in model.inputs[-1] if item.get('type') == 'function_call_output')
        self.assertEqual([p['type'] for p in output], ['input_text', 'input_image'])
        self.assertEqual(json.loads(output[0]['text']), facts)
        self.assertEqual(output[1]['image_url'], chart['image'])

    async def test_runner_preserves_tool_failures(self):
        call = [('assess_visible_chart', {})]
        missing = (await self.run_controlled(call))[0]['result']
        self.assertEqual(missing, {'status': 'missing_capture', 'error_code': 'chart_capture_required'})
        invalid = (await self.run_controlled(call, dict(capture(), image='bad image')))[0]['result']
        self.assertEqual(invalid['status'], 'invalid_image')
        self.assertTrue(invalid['error_code'])
        self.assertEqual(self.provider.received, [])
        self.provider.failure = ProviderFailure('timeout', 'controlled_timeout')
        failure = (await self.run_controlled(call, capture()))[0]['result']
        self.assertEqual((failure['status'], failure['error_code'], failure['choice']),
                         ('timeout', 'controlled_timeout', None))
        self.assertEqual(failure, self.decisions.get(failure['id']))
        bad_args = (await self.run_controlled([('lookup_trading_rules', {})]))[0]['result']
        self.assertEqual(bad_args, {'status': 'tool_error', 'error_code': 'invalid_tool_arguments'})

    async def test_previous_assessment_is_scoped_and_survives_a_failed_decision(self):
        identifier = str(uuid4())
        chart = ChartCapture.model_validate(capture())
        live = await self.decisions.decide(chart, conversation_id=identifier, data_mode='live')
        replay = await self.decisions.decide(chart, conversation_id=identifier, data_mode='replay')
        await self.decisions.decide(chart.model_copy(update={'ticker': 'MSFT'}),
                                    conversation_id=identifier, data_mode='replay')
        self.provider.failure = ProviderFailure('timeout', 'controlled_timeout')
        await self.decisions.decide(chart, conversation_id=identifier, data_mode='replay')
        self.assertEqual(self.decisions.previous_assessment(identifier, 'AAPL', 'replay'), replay)
        self.assertEqual(self.decisions.previous_assessment(identifier, 'AAPL', 'live'), live)
        self.assertIsNone(self.decisions.previous_assessment(str(uuid4()), 'AAPL', 'replay'))

    async def test_strategy_comparisons_use_same_variant_and_an_earlier_chart(self):
        from backend.classroom_decisions import STRATEGY_QUESTION
        from backend.daily_strategy import StrategySelection

        self.provider.response = dict(model=self.provider.model, answers=[
            dict(name=STRATEGY_QUESTION, type='choice', choice='hold')])
        chat = uuid4()
        async def turn(variant, stamp, calls):
            model = ControlledModel(calls)
            request = DeskAgentRequest(question='Assess and compare this strategy session.',
                capture=dict(capture(), candle_timestamp=stamp, last_quote_at=stamp),
                conversation_id=chat, data_mode='replay', strategy=StrategySelection(variant=variant))
            with patch.dict(os.environ, {'OPENAI_API_KEY': 'offline-placeholder'}), patch(
                    'backend.desk_agent.build_desk_agent', return_value=build_desk_agent(model, strategy=True)):
                result = await run_desk_agent(request, self.decisions)
            self.assertEqual(result['status'], 'ok')
            return result, model.inputs[0]

        at = '2025-06-09T14:00:00Z'
        later = '2025-06-10T14:00:00Z'
        first, messages = await turn('sma200', at, [('assess_visible_chart', {})])
        self.assertEqual([m['role'] for m in messages], ['user'])
        decision = first['tool_results'][0]['result']
        self.assertEqual(first['previous_assessment'], None)
        self.assertEqual(self.provider.received[0]['input'][0]['content'][2]['data'], decision['strategy_facts'])
        self.assertEqual(decision['strategy_facts']['cutoff'], '2025-06-06T20:00:00Z')
        self.assertEqual(decision['status'], 'valid')
        second, messages = await turn('sma200', later, [('assess_visible_chart', {})])
        self.assertEqual([m['role'] for m in messages], ['user', 'assistant', 'user'])
        self.assertIn('2025-06-09T14:00', messages[0]['content'])
        self.assertEqual(messages[1]['content'], first['answer'])
        self.assertEqual(second['previous_assessment'], decision)
        self.assertEqual(second['tool_results'][0]['result']['strategy_facts']['cutoff'], '2025-06-09T20:00:00Z')
        earlier, messages = await turn('sma200', at, [('read_strategy_facts', {})])
        self.assertEqual(len(messages), 3)
        self.assertNotIn('2025-06-10', json.dumps(messages))
        self.assertEqual(earlier['previous_assessment'], decision)
        self.assertEqual(earlier['tool_results'][0]['result']['strategy_facts'], decision['strategy_facts'])
        unrelated, messages = await turn('ema200', later, [('read_strategy_facts', {})])
        self.assertEqual(len(messages), 1)
        self.assertIsNone(unrelated['previous_assessment'])
        self.assertEqual(len(self.provider.received), 2)



class SavedPaperChatTests(unittest.IsolatedAsyncioTestCase):
    from backend import test_automation as fixture
    setUp = fixture.AutomationTests.setUp
    quote = fixture.AutomationTests.quote
    claim = fixture.AutomationTests.claim
    capture = fixture.AutomationTests.capture

    async def test_answers_use_saved_decision_and_current_fill_status(self):
        from backend.chart_decisions import decide_image

        store = ClassroomDecisions(self.state)
        conversation = uuid4()
        claim = self.claim()
        manual = await decide_image(self.ds, claim['snapshot']['snapshot']['snapshot_id'], self.capture(claim))
        attempt = await self.auto.analyze(claim['attempt']['id'], self.capture(claim))
        selected = attempt['decision_id']

        async def ask(identifier, question):
            model = ControlledModel([])
            agent = build_paper_agent(model)
            self.assertEqual(agent.tools, [])
            self.assertIn('Lead with the direct answer', agent.instructions)
            self.assertIn('Markdown bullets', agent.instructions)
            self.assertIn(TRADING_GUIDANCE, agent.instructions)
            request = DeskAgentRequest(question=question, decision_id=identifier, conversation_id=conversation)
            with patch.dict(os.environ, {'OPENAI_API_KEY': 'offline-placeholder'}), patch(
                    'backend.desk_agent.build_paper_agent', return_value=agent):
                answer = await run_desk_agent(request, store)
            self.assertEqual(answer['status'], 'ok')
            self.assertEqual(answer['tool_results'], [])
            messages = model.inputs[0]
            record = json.loads(messages[0]['content'].split('\n', 1)[1])
            self.assertEqual(messages[0]['role'], 'developer')
            self.assertEqual(record['decision_id'], identifier)
            return record, messages[1:]

        before = self.broker.snapshot(self.account)
        pending, _ = await ask(selected, 'Has my order filled?')
        self.assertFalse(pending['paper_outcome']['trade_recorded'])
        self.assertEqual(before, self.broker.snapshot(self.account))
        self.quote('2026-11-10T15:09:10Z', 20)
        before = self.broker.snapshot(self.account)
        fills_before = self.provider.calls
        filled, history = await ask(selected, 'And now?')
        self.assertEqual([message['role'] for message in history], ['user', 'assistant', 'user'])
        self.assertEqual(history[0]['content'], 'Has my order filled?')
        self.assertEqual(filled['paper_outcome']['fill_account']['cash'], '920')
        self.assertEqual(filled['paper_outcome']['fill_account']['shares'], 4)
        self.assertEqual(filled['frozen_account']['cash'], '1000')
        self.assertEqual(filled['reviewer']['verdict'], 'support_buy')
        unrelated, history = await ask(manual['id'], 'Which decision is this?')
        self.assertEqual(len(history), 1)
        self.assertFalse(unrelated['paper_outcome']['trade_recorded'])
        self.assertEqual(self.broker.snapshot(self.account), before)
        self.assertEqual(self.provider.calls, fills_before)

    async def test_missing_record_has_no_model_call_and_mixed_inputs_are_rejected(self):
        from fastapi import Response
        from pydantic import ValidationError
        from backend.main import app, desk_agent

        store = ClassroomDecisions(self.state)
        identifier = uuid4()
        for extra in [dict(capture=capture()), dict(data_mode='replay'),
                      dict(data_mode='live', strategy={'variant': 'baseline'})]:
            with self.assertRaises(ValidationError):
                DeskAgentRequest(question='Why?', decision_id=identifier, **extra)

        with patch.object(app.state, 'classroom_decisions', store, create=True), patch(
                'backend.desk_agent.build_paper_agent') as create_agent:
            response = Response()
            result = await desk_agent(DeskAgentRequest(question='Why?', decision_id=identifier), response)
            self.assertEqual((response.status_code, result['error_code']), (404, 'paper_decision_not_found'))
            create_agent.assert_not_called()
