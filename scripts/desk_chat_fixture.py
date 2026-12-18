"""Disposable chart and controlled providers for the chat SmokeTest."""
from contextlib import asynccontextmanager
from datetime import datetime
import os
import json
import sqlite3
from hashlib import sha256
from base64 import b64decode
from zoneinfo import ZoneInfo

from backend import desk_agent
from backend.classroom_decisions import ClassroomDecisions, QUESTION
from backend.decision_provider import MODEL, ProviderFailure
from backend.relative_strength import BENCHMARK
from backend.trading_guidance import TRADING_GUIDANCE
from scripts.decision_fixture import app, lifespan as chart_lifespan


def eastern_cutoff(facts):
    cutoff = datetime.fromisoformat(facts['cutoff']).astimezone(ZoneInfo('America/New_York'))
    return f'{cutoff:%Y-%m-%d %H:%M} ET'


class DecisionProvider:
    name, model, mode, timeout = 'controlled-chat', MODEL, 'controlled', 2
    calls = 0

    def post(self, body):
        self.calls += 1
        assert TRADING_GUIDANCE in body['questions'][0]['instructions']
        if body['questions'][0]['name'] == 'daily_strategy_action':
            parts = body['input'][0]['content']
            facts = parts[2]['data']
            assert parts[1]['data']['ticker'] == facts['ticker']
            assert 'orders' not in facts and 'fill_price' not in facts
            png_hash = sha256(b64decode(parts[-1]['image_url'].split(',')[1])).hexdigest()
            with sqlite3.connect(os.environ['ARBITRADE_CONFIG_DATABASE']) as db:
                db.execute('CREATE TABLE IF NOT EXISTS strategy_payloads (facts TEXT, png_hash TEXT)')
                db.execute('INSERT INTO strategy_payloads VALUES (?,?)', (json.dumps(facts), png_hash))
            if self.calls == 3:
                raise ProviderFailure('timeout', 'controlled_strategy_timeout')
            # A deliberate disagreement verifies that AI cannot replace the deterministic verdict.
            return dict(model=MODEL, answers=[dict(name='daily_strategy_action', type='choice', choice='buy',
                probabilities=[dict(value='buy', probability=.65)])])
        if self.calls == 2 and os.environ.get('ARBITRADE_CHAT_CONVERSATION') == '1':
            return dict(model=MODEL, answers=[dict(name=QUESTION, type='choice', choice='short',
                probabilities=[dict(value='short', probability=.64)])])
        if self.calls == 2:
            raise ProviderFailure('timeout', 'controlled_chart_timeout')
        return dict(model=MODEL, answers=[dict(name=QUESTION, type='choice', choice='long',
            probabilities=[dict(value='long', probability=.72)])])


def build_controlled_agent(*, strategy=False):
    from backend.test_desk_agent import ControlledModel
    from agents import ModelResponse, Usage
    from openai.types.responses import ResponseOutputMessage, ResponseOutputText

    class ChatModel(ControlledModel):
        async def get_response(self, system_instructions, input, model_settings, *args, **kwargs):
            if not self.inputs:
                self.question = input if isinstance(input, str) else input[-1]['content']
                command = self.question.split(maxsplit=1)[0].lower() == '/assess-chart'
                if 'August 7 low' in self.question and 'September 4 high' in self.question:
                    assert model_settings.tool_choice == 'compare_weekly_levels'
                    self.calls = [('compare_weekly_levels', dict(ticker='AAPL', kind='bullish_wave',
                                   first_date='2026-08-07', second_date='2026-09-04', through_date=None))]
                    return await super().get_response(system_instructions, input, model_settings, *args, **kwargs)
                historical = self.question.startswith('Inspect IBM daily')
                assert model_settings.tool_choice == ('assess_visible_chart' if command else 'inspect_chart' if historical else None)
                assert 'An attached chart alone does not request an assessment.' in system_instructions
                assert 'America/New_York, YYYY-MM-DD HH:MM ET' in system_instructions
                assert 'one to three short sentences or up to three short bullets' in system_instructions
                assert 'Markdown bullets' in system_instructions
                assert TRADING_GUIDANCE in system_instructions
                if historical:
                    self.calls = [('inspect_chart', dict(ticker='IBM', timeframe='1d', focus='Check $305', indicators=[],
                                                        start_date='2026-07-06', end_date='2026-07-08', bar_count=None))]
                    return await super().get_response(system_instructions, input, model_settings, *args, **kwargs)
                if strategy:
                    session = json.loads(system_instructions.split('\nSelected session: ')[1].split('\n')[0])
                    assert session['strategy_facts']['ticker'] == 'AAPL'
                    if self.question == 'this particular signal':
                        assert input[-3]['role'] == 'user' and 'why was it worthwhile as a buy signal?' in input[-3]['content']
                        assert input[-2]['role'] == 'assistant' and eastern_cutoff(session['strategy_facts']) in input[-2]['content']
                    if self.question == 'Which session is selected?':
                        assert len(input) == 1
                    name = ('assess_visible_chart' if command or self.question.startswith('Assess') else
                            'lookup_trading_rules' if self.question.startswith('Explain') else 'read_strategy_facts')
                    self.calls = [(name, {'topic': 'wait'} if name == 'lookup_trading_rules' else {})]
                    return await super().get_response(system_instructions, input, model_settings, *args, **kwargs)
                if self.question != 'Should I wait?':
                    self.calls = ([('lookup_trading_rules', {'topic': 'wait'})]
                                  if self.question.startswith(('Explain', 'What does WAIT')) else [('assess_visible_chart', {})])
                    return await super().get_response(system_instructions, input, model_settings, *args, **kwargs)
            assert model_settings.tool_choice is None
            if strategy:
                tool = next(item for item in input if isinstance(item, dict) and item.get('type') == 'function_call_output')
                import ast
                # The SDK accepts dict tool outputs and serializes them for the model.
                raw = tool['output']
                try:
                    result = json.loads(raw)
                except ValueError:
                    result = ast.literal_eval(raw)
                facts = result.get('strategy_facts')
                if result.get('error_code'):
                    text = 'Assessment failed: ' + result['error_code']
                elif facts:
                    cutoff = eastern_cutoff(facts)
                    text = (f"{facts['ticker']} {facts['variant']} at {cutoff}: {facts['verdict']}, "
                            f"{facts['reason']}. Close {facts['close']:.2f}, SMA 200 {facts['sma200']:.2f}.")
                    if result.get('choice'):
                        text += f" Model: {result['choice']} at {result['answer']['probabilities'][0]['probability']:.0%}."
                    elif facts['variant'] == 'baseline' and facts['verdict'] == 'buy':
                        text = (f"{facts['ticker']} at {cutoff}: the account was flat and the 20-day "
                                f"average ({facts['sma20']:.2f}) crossed above the 50-day average "
                                f"({facts['sma50']:.2f}). That triggered the baseline buy. The later return "
                                "was unknown at the signal close.")
                else:
                    text = result['daily_strategy_rules']
            elif self.question.startswith('Inspect IBM daily'):
                tool = next(item for item in input if isinstance(item, dict) and item.get('type') == 'function_call_output')
                facts, image = tool['output']
                result = json.loads(facts['text'])
                assert result['range_high'] == dict(time='2026-07-07', price=305)
                assert image['image_url'].startswith('data:image/png;base64,')
                text = 'IBM reached $305 on July 7, 2026.'
            elif self.question == 'Should I wait?':
                text = 'Would you like the wait rule explained or a new chart assessment?'
            elif self.question.startswith('What does WAIT'):
                text = ('**WAIT** keeps the account flat.\n\n'
                        '- Stay out of the market.\n- Review the *next* signal.\n\n'
                        '1. Check `20/50 SMA`.\n2. See the [rules](https://example.com/rules).\n\n'
                        '<span>Literal HTML</span> [blocked](javascript:void%200)')
            elif self.question.startswith('Explain'):
                text = 'Wait remains flat.'
            elif 'controlled_chart_timeout' in str(input):
                text = 'The chart assessment timed out.'
            elif 'compare' in self.question:
                marker = '\nEarlier assessment evidence: '
                if marker in system_instructions:
                    prior = system_instructions.split(marker, 1)[1]
                    assert '"choice":"long"' in prior and '15:00' in prior and '0.72' in prior
                    assert 'short' in str(input) and '0.64' in str(input)
                    text = 'AAPL at 2026-11-10 10:00 ET was long at 72%. At 2026-11-10 10:01 ET it is short at 64%.'
                else:
                    text = 'The new assessment was long at 72%. There is no earlier assessment in this chat.'
            else:
                assert '0.72' in str(input)
                text = 'The assessment returned long with 72% probability.'
            return ModelResponse(output=[ResponseOutputMessage(
                id='msg_chat', type='message', role='assistant', status='completed',
                content=[ResponseOutputText(type='output_text', text=text, annotations=[])],
            )], usage=Usage(), response_id=None)

    return build_agent(ChatModel([]), strategy=strategy)


build_agent = desk_agent.build_desk_agent
build_research = desk_agent.build_stock_research_agent


def build_controlled_research():
    from backend.test_desk_agent import ControlledModel
    from agents import ModelResponse, Usage
    from openai.types.responses import ResponseOutputMessage, ResponseOutputText

    class ResearchModel(ControlledModel):
        async def get_response(self, system_instructions, input, *args, **kwargs):
            if not self.inputs:
                question = input[-1]['content']
                if 'MSFT' in question:
                    self.calls = [('get_reported_earnings', {'ticker': 'MSFT'})]
                elif 'Nano Banana' in question:
                    self.calls = [('get_company_news', {'ticker': None, 'days': 7, 'query': 'Nano Banana'})]
                else:
                    self.calls = [('get_company_news', {'ticker': None, 'days': 7})]
                return await super().get_response(system_instructions, input, *args, **kwargs)
            return ModelResponse(output=[ResponseOutputMessage(id='msg_research', type='message', role='assistant',
                status='completed', content=[ResponseOutputText(type='output_text',
                    text='**Controlled answer.** [Unsupported link](https://example.com/model-link)', annotations=[])])],
                usage=Usage(), response_id=None)

    return build_research(ResearchModel([]))


async def fixture_plan(request, history):
    from backend.desk_orchestrator import Assignment, Plan

    question = request.question
    ticker = 'MSFT' if 'MSFT' in question else request.ticker
    roles = [request.preferred_agent or 'desk']
    if question == 'Earnings and strategy for MSFT':
        roles = ['stock_research', 'trade_strategist']
    elif question.startswith('Inspect IBM daily'):
        ticker = 'IBM'
    elif question == 'Any update?':
        return Plan(tasks=[], clarification='On the earnings or the strategy?')
    elif question == 'Test':
        return Plan(tasks=[], clarification='Ready to help with your chart.')
    elif question == 'What did it report?':
        assert 'MSFT' in history[-1]['content']
        roles, ticker, question = ['stock_research'], 'MSFT', 'What did MSFT report?'
    elif question == 'Explain the wait rule.':
        roles = ['desk']
    elif 'report?' in question or 'recent news' in question.lower():
        roles = ['stock_research']
    return Plan(tasks=[Assignment(specialist=role, question=question, ticker=ticker) for role in roles],
                clarification=None)


@asynccontextmanager
async def lifespan(application):
    async with chart_lifespan(application):
        from backend.market_analysis import MarketAnalysis
        application.state.market_analysis = MarketAnalysis(application.state.indicator_store.path, None, enabled=False)
        if os.environ.get('ARBITRADE_CHAT_SMOKE_PROVIDER') == 'live':
            from dotenv import load_dotenv
            from scripts.smoke_test import ROOT
            load_dotenv(ROOT / '.env', override=False, interpolate=False)
            load_dotenv(ROOT / 'backend/.env', override=False, interpolate=False)
            yield
        else:
            from unittest.mock import patch
            from backend.decision_research import DecisionResearch, schedule
            from datetime import datetime, UTC
            from backend.company_news import company_news
            from backend.stock_research_agent import stock_filings
            from backend.stock_news import stock_news
            from backend.voice import configuration

            class ResearchVoiceProvider:
                mode = 'mocked'

                def create(self, sdp, record, *, research=None, orchestrator=None, allow_handoff=False):
                    if orchestrator:
                        config = configuration(None, orchestrator=orchestrator)
                        assert config['delegation']['responses']['tools'][0]['name'] == 'ask_desk'
                        return dict(session={'id': 'live_mock_desk'}, transport={'type': 'webrtc', 'sdp': 'v=0'})
                    config = configuration(record, research=research, allow_handoff=allow_handoff)
                    tools = ['get_company_news', 'get_reported_earnings']
                    if allow_handoff:
                        tools.append('ask_desk')
                    assert [t['name'] for t in config['delegation']['responses']['tools']] == tools
                    return dict(session={'id': 'live_mock_research'}, transport={'type': 'webrtc', 'sdp': 'v=0'})

            os.environ['OPENAI_API_KEY'] = 'offline-placeholder'
            application.state.voice_provider = ResearchVoiceProvider()
            research = DecisionResearch(application.state.feed.database, clock=application.state.paper_clock)
            def chart_rows(ticker, now):
                if ticker in ('LAES', 'XLK'):
                    step = 2 if ticker == 'LAES' else 1
                    rows = []
                    for day, _, close_time in schedule(now.date()):
                        if day < '2026-07-01' or close_time > now:
                            continue
                        close = 100 + step * len(rows)
                        rows.append(dict(date=day, open=close, high=close+1, low=close-1, close=close, volume=100))
                    return rows, now
                # The synthetic AAPL chart has no matching daily archive for investor context.
                if ticker in ('AAPL', 'SPY', BENCHMARK):
                    return [], now
                assert ticker == 'IBM'
                return ([dict(date=f'2026-07-0{day}', open=300, high=305 if day == 7 else 303,
                              low=298, close=301, volume=100) for day in (6, 7, 8)], now)
            research.cached_rows = chart_rows
            application.state.decision_research = research
            desk_agent.build_desk_agent = build_controlled_agent
            application.state.classroom_decisions = ClassroomDecisions(
                application.state.paper.path, DecisionProvider())
            try:
                with patch('backend.desk_orchestrator.plan_turn', fixture_plan), patch(
                    'backend.desk_orchestrator.combine', return_value='Company Reporter checked MSFT. Trade Strategist checked the library.'
                ), patch('backend.trade_strategist.generate', return_value=None), patch.object(desk_agent, 'build_stock_research_agent', build_controlled_research), patch.object(
                    stock_news, 'get', side_effect=lambda ticker, days=7: dict(status='ok', ticker=ticker,
                        fetched_at='2026-12-07T17:00:00Z', sources=[dict(title='Fixture company news',
                            publisher='Example', published_at='2026-12-07T16:00:00Z', url='https://example.com/aapl')])
                ), patch.object(company_news, 'now', return_value=datetime(2026, 12, 9, 16, tzinfo=UTC)), patch.object(
                    company_news.official, 'snapshot', return_value=([dict(title='Introducing Nano Banana 3', publisher='Google',
                        published_at='2026-12-08T17:00:00+00:00', url='https://blog.google/innovation-and-ai/models-and-research/gemini-models/nano-banana-3/',
                        description='Google introduces its latest image model.', lab='Google', official=True)], 0)
                ), patch.object(stock_filings, 'get', side_effect=lambda ticker: dict(status='ok', ticker=ticker,
                    sources=[dict(title='Fixture quarterly filing', publisher='SEC EDGAR', filed_on='2026-10-29',
                                  url='https://www.sec.gov/example.htm')])):
                    yield
            finally:
                desk_agent.build_desk_agent = build_agent


app.router.lifespan_context = lifespan
