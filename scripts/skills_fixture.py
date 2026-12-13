"""Run the Skills browser check with a controlled description model."""

from contextlib import asynccontextmanager
import json
from types import SimpleNamespace
from unittest.mock import patch

from openai import APIConnectionError

from backend.decision_research import DecisionResearch, schedule
from backend.market_analysis import MarketAnalysis
from backend.stock_filings import StockFilings
from backend.watchlist_news import service as watchlist_news
from scripts.history_fixture import app, lifespan


def earnings(ticker):
    if ticker == 'NTDOY':
        return StockFilings(read=lambda *args, **kwargs: {}).get(ticker)
    url = 'https://www.sec.gov/Archives/edgar/data/320193/000032019326000001/example.htm'
    return dict(status='ok', ticker=ticker, quarter=dict(period_end='2026-09-26', filing_date='2026-10-30',
                revenue=dict(value=100_000_000, unit='USD', basis='reported'),
                diluted_eps=None), prior_year_quarter=dict(period_end='2025-09-27',
                revenue=dict(value=90_000_000, unit='USD', basis='fiscal_year_minus_nine_months'),
                diluted_eps=dict(value=1.5, unit='USD/shares', basis='reported')),
                sources=[dict(title='10-K · 2026-10-30', url=url, publisher='SEC EDGAR', filed_on='2026-10-30')])


def daily_rows(ticker, now):
    step = {'SPY': .75, 'XLK': .25, 'AAPL': .5, 'XOM': 1.25, 'XLE': -.25}[ticker]
    rows = []
    for day, _, close_time in schedule(now.date()):
        if day >= '2026-02-02' and close_time <= now:
            close = 100 + step * len(rows)
            rows.append(dict(date=day, open=close, high=close+1, low=close-1, close=close, volume=100))
    return rows, now


def classification(ticker):
    sector, etf = {'AAPL': ('Technology', 'XLK'), 'XOM': ('Energy', 'XLE')}[ticker]
    return dict(sector=sector, benchmark=etf, classification_source='Fixture equity profile')


@asynccontextmanager
async def skills_lifespan(application):
    calls = application.state.description_calls = {}

    def describe(**options):
        skill = json.loads(options['input'])
        command = skill['command']
        calls[command] = calls.get(command, 0) + 1
        assert options['store'] is False and skill['prompt'].strip()
        if command == '/slash-echo':
            raise APIConnectionError(request=None)
        return SimpleNamespace(status='completed', output_text=f'Summarize evidence for {command}.')

    with (patch.dict('os.environ', {'OPENAI_API_KEY': 'controlled-skills-key'}), patch('openai.OpenAI') as client,
          patch('backend.check_earnings_skill.stock_filings.get', side_effect=earnings),
          patch('backend.decision_research.sector_benchmark', side_effect=classification),
          patch.object(watchlist_news, 'provider', return_value=([], False)),
          patch('backend.desk_orchestrator.plan_turn', side_effect=AssertionError('Skills must bypass planning'))):
        client.return_value.__enter__.return_value.responses.create.side_effect = describe
        async with lifespan(application):
            research = DecisionResearch(application.state.feed.database, clock=application.state.paper_clock)
            research.cached_rows = daily_rows
            application.state.decision_research = research
            application.state.market_analysis = MarketAnalysis(application.state.indicator_store.path, None, enabled=False)
            yield


app.router.lifespan_context = skills_lifespan


@app.get('/api/skills-fixture/description-calls')
def description_calls():
    return app.state.description_calls
