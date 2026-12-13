"""Exercise the real chat and report routes with an offline OpenAI transport."""
from contextlib import asynccontextmanager, closing
from io import BytesIO
import json
import os
import sqlite3
from unittest.mock import patch
from urllib.error import HTTPError

import httpx2
from openai import AsyncOpenAI, OpenAI

from backend import watchlist_news
from backend.market_analysis import MarketAnalysis, build_report
from backend.market_analysis_models import MarketAnalysisModels
from backend.voice import LiveVoice
from scripts.history_fixture import lifespan
from scripts.market_analysis_fixture import DecisionProvider, History, NOW, chart_minutes, intraday
from scripts.watchlist_news_fixture import NOW as NEWS_NOW, app, provider, rank

PROVIDER_TEXT = 'Fixture-only provider message'
RECOVERED = 'The controlled provider answered.'
MODE = 'exhausted'


def provider_response(request):
    if MODE == 'recovered':
        return httpx2.Response(200, json=dict(id='fixture-response', created_at=0, status='completed',
            model='fixture', output=[dict(type='message', id='fixture-message', role='assistant',
                status='completed', content=[dict(type='output_text', text=RECOVERED, annotations=[])])]))
    code = 'rate_limit_exceeded' if MODE == 'busy' else 'insufficient_quota'
    return httpx2.Response(429, json={'error': {'code': code, 'type': code, 'message': PROVIDER_TEXT}})


def async_client(**options):
    options.update(api_key='offline-placeholder', http_client=httpx2.AsyncClient(
        transport=httpx2.MockTransport(provider_response)))
    return AsyncOpenAI(**options)


def sync_client(**options):
    return OpenAI(api_key='offline-placeholder', **options,
        http_client=httpx2.Client(transport=httpx2.MockTransport(provider_response)))


def voice_http_error(request, **options):
    data = {'error': {'code': 'credit_balance_exhausted', 'message': PROVIDER_TEXT}}
    raise HTTPError(request.full_url, 429, 'Controlled quota failure', {}, BytesIO(json.dumps(data).encode()))


@asynccontextmanager
async def controlled(application):
    global MODE
    MODE = 'exhausted'
    async with lifespan(application):
        history = History()

        async def build(tickers, slot):
            return await build_report(history, tickers, slot, clock=lambda: NOW,
                                      fetch_bars=intraday, fetch_minutes=chart_minutes)

        decisions = application.state.classroom_decisions
        decisions.provider = DecisionProvider()
        service = application.state.market_analysis = MarketAnalysis(application.state.indicator_store.path,
            build, models=MarketAnalysisModels(decisions), clock=lambda: NOW)
        watchlist_news.service = watchlist_news.WatchlistNews(provider=provider, rank=rank, now=lambda: NEWS_NOW)
        application.state.voice_provider = LiveVoice()
        with (patch.dict(os.environ, OPENAI_API_KEY='offline-placeholder'),
              patch('agents.models.openai_provider.AsyncOpenAI', new=async_client),
              patch('openai.AsyncOpenAI', new=async_client),
              patch('openai.OpenAI', new=sync_client),
              patch('backend.voice.urlopen', new=voice_http_error)):
            service.save(['AAPL', 'MSFT'])
            await service.run_once()
            yield


@app.put('/api/fixture/billing/{mode}')
def set_mode(mode: str):
    global MODE
    assert mode in ('exhausted', 'busy', 'recovered')
    MODE = mode
    return {'mode': mode}


@app.get('/api/fixture/billing')
def audit():
    with closing(sqlite3.connect(app.state.indicator_store.path)) as db:
        return {'chats': db.execute('SELECT question, answer FROM desk_chat_turns').fetchall(),
                'ticker_summaries': db.execute('SELECT COUNT(*) FROM market_ticker_summaries').fetchone()[0]}


app.router.lifespan_context = controlled
