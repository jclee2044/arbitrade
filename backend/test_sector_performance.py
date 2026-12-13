"""Sector comparison uses an independent route and matched closing prices."""
from datetime import UTC, date, datetime
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch
from uuid import uuid4

from backend.classroom_decisions import ClassroomDecisions
from backend.decision_research import DecisionResearch, schedule
from backend.desk_agent import DeskAgentRequest, run_desk_agent
from backend.sector_performance import comparison_ticker, sector_benchmark
from backend.test_classroom_decisions import Provider


class SectorPerformanceTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        path = Path(directory.name) / 'state.sqlite3'
        self.decisions = ClassroomDecisions(path, Provider())
        self.now = datetime(2026, 11, 12, 22, tzinfo=UTC)
        self.cutoff = datetime(2026, 11, 10, 15, tzinfo=UTC)
        self.research = DecisionResearch(path, clock=lambda: self.now)
        sessions = schedule(date(2026, 11, 12))
        self.dates = [day for day, _, closed in sessions if day >= '2026-02-02' and closed <= self.now]

    def rows(self, ticker, now):
        step = {'LAES': 2, 'XLK': 1, 'SPY': .5}[ticker]
        rows = []
        for index, day in enumerate(self.dates):
            close = 100 + step * index
            rows.append(dict(date=day, open=close, high=close+1, low=close-1, close=close, volume=100))
        return rows, now

    def test_supported_phrasing_and_explicit_ticker_priority(self):
        self.assertEqual(comparison_ticker('How is LAES performance against its sector performance?', 'AAPL'), 'LAES')
        self.assertEqual(comparison_ticker('What is laes’s relative strength versus its sector ETF?', 'AAPL'), 'LAES')
        self.assertEqual(comparison_ticker('Compare this stock to its sector and include relative strength', 'AAPL'), 'AAPL')
        self.assertIsNone(comparison_ticker('Compare LAES to its sector during 2025', 'AAPL'))
        self.assertIsNone(comparison_ticker('Compare LAES to its sector and summarize earnings', 'AAPL'))
        self.assertIsNone(comparison_ticker('Is this one a buy?', 'LAES'))

    def test_company_profile_requires_equity_and_matching_symbol(self):
        with patch('yfinance.Ticker') as ticker:
            profile = ticker.return_value.get_info
            profile.return_value = dict(symbol='XOM', quoteType='EQUITY', sectorKey='energy', industry='Oil & Gas')
            self.assertEqual(sector_benchmark('XOM')['benchmark'], 'XLE')
            self.assertIsNone(sector_benchmark('BOGUS'))
            profile.return_value.update(quoteType='ETF')
            self.assertIsNone(sector_benchmark('XOM'))
            self.assertIsNone(sector_benchmark('XLK'))
            self.assertEqual(sector_benchmark('LAES')['benchmark'], 'XLK')
            self.assertEqual(profile.call_count, 3)

    async def test_separate_daily_and_relative_strength_windows_avoid_lookahead(self):
        with patch.object(self.research, 'cached_rows', side_effect=self.rows) as data:
            result = await self.research.sector_performance('LAES', cutoff=self.cutoff)
        self.assertCountEqual([call.args[0] for call in data.call_args_list], ['LAES', 'XLK'])
        self.assertEqual(result['through'], '2026-11-09')
        daily, month = result['windows']
        self.assertEqual((daily['from_session'], month['sessions']), ('2026-11-06', 20))
        self.assertAlmostEqual(daily['stock_change_pct'] - daily['benchmark_change_pct'], daily['difference_pp'])
        strength = result['relative_strength']
        self.assertEqual((strength['weeks'], strength['through']), (13, '2026-11-06'))
        first, last = (self.dates.index(strength[key]) for key in ('from_session', 'through'))
        expected = ((100+2*last) / (100+last)) / ((100+2*first) / (100+first)) - 1
        self.assertAlmostEqual(strength['change_pct'], 100*expected)

    async def test_missing_etf_bar_does_not_compare_mismatched_dates(self):
        def missing(ticker, now):
            rows, receipt = self.rows(ticker, now)
            return (rows[:-1] if ticker == 'XLK' else rows), receipt

        with patch.object(self.research, 'cached_rows', side_effect=missing):
            result = await self.research.sector_performance('LAES')
        self.assertEqual((result['status'], result['windows']), ('partial', []))
        self.assertEqual(result['relative_strength']['through'], '2026-11-06')

    async def test_route_runs_without_planner_or_openai_and_saves_one_turn(self):
        cid = uuid4()
        question = 'How is LAES performance against its sector performance?'
        request = DeskAgentRequest(question=question, agent='orchestrator', ticker='AAPL', data_mode='live',
                                   preferred_agent='stock_research', conversation_id=cid)
        with patch('backend.desk_orchestrator.plan_turn', side_effect=AssertionError('Planner must not run')), patch.object(
                self.research, 'cached_rows', side_effect=self.rows):
            reply = await run_desk_agent(request, self.decisions, self.research)
        self.assertEqual(reply['status'], 'ok')
        branch, = reply['activity']['specialists']
        self.assertEqual((branch['specialist'], branch['ticker']), ('Chart Evaluator', 'LAES'))
        self.assertEqual([call['name'] for call in branch['tools']], ['compare_sector_performance'])
        self.assertIn('13-week relative strength', reply['answer'])
        history = self.decisions.recent_chat_messages(f'["{cid}", "orchestrator"]', '')
        self.assertEqual([row['role'] for row in history], ['user', 'assistant'])

    async def test_contextualize_routes_explicit_ticker_and_aligns_all_three_charts(self):
        request = DeskAgentRequest(question='/CONTEXTUALIZE $laes', agent='orchestrator', ticker='AAPL',
                                   preferred_agent='trade_strategist', data_mode='live')
        with patch('backend.desk_orchestrator.plan_turn', side_effect=AssertionError('Planner must not run')), patch.object(
                self.research, 'cached_rows', side_effect=self.rows) as data:
            reply = await run_desk_agent(request, self.decisions, self.research)
        self.assertCountEqual([call.args[0] for call in data.call_args_list], ['LAES', 'XLK', 'SPY'])
        self.assertEqual(reply['activity']['routing'], 'command')
        branch, = reply['activity']['specialists']
        self.assertEqual((branch['specialist'], branch['ticker']), ('Chart Evaluator', 'LAES'))
        tool, = reply['tool_results']
        self.assertEqual(tool['name'], 'contextualize_chart')
        evidence = tool['result']
        self.assertEqual(evidence['status'], 'ok')
        self.assertEqual(evidence['through'], '2026-11-12')
        self.assertEqual({reading['through'] for reading in evidence['weekly_trends'].values()}, {'2026-11-06'})
        for benchmark, step in [('SPY', .5), ('XLK', 1)]:
            strength = evidence['comparisons'][benchmark]['relative_strength']
            first, last = (self.dates.index(strength[key]) for key in ('from_session', 'through'))
            expected = ((100+2*last)/(100+step*last)) / ((100+2*first)/(100+step*first)) - 1
            self.assertAlmostEqual(strength['change_pct'], 100*expected)
            self.assertIn(f'{expected*100:+.2f}%', reply['answer'])

    async def test_contextualize_keeps_market_comparison_when_sector_is_unknown(self):
        with patch.object(self.research, 'cached_rows', side_effect=self.rows), patch(
                'backend.decision_research.sector_benchmark', return_value=None):
            result = await self.research.chart_context('LAES', cutoff=self.cutoff)
        self.assertIsNone(result['sector'])
        self.assertEqual(result['status'], 'partial')
        self.assertEqual(result['through'], '2026-11-09')
        self.assertEqual(list(result['comparisons']), ['SPY'])
        self.assertEqual(result['comparisons']['SPY']['relative_strength']['through'], '2026-11-06')

    async def test_contextualize_rejects_multiple_tickers(self):
        request = DeskAgentRequest(question='/contextualize LAES SPY', agent='orchestrator', ticker='AAPL',
                                   data_mode='live')
        with patch.object(self.research, 'chart_context', side_effect=AssertionError('Ticker must be validated')):
            reply = await run_desk_agent(request, self.decisions, self.research)
        self.assertIn('enter one ticker', reply['answer'])
        self.assertEqual(reply['tool_results'], [])
