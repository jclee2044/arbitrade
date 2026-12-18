"""Exercise the real chat and report routes with an offline OpenAI transport."""
from contextlib import asynccontextmanager, closing
from io import BytesIO
import json
import os
import sqlite3
from functools import partial
from unittest.mock import patch
from urllib.error import HTTPError

import httpx2
from backend import openai_usage, watchlist_news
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
        return httpx2.Response(200, headers={'x-request-id': 'req_fixture'},
            json=dict(id='resp_fixture', created_at=0, status='completed', model='gpt-fixture',
            usage=dict(input_tokens=50, output_tokens=9, total_tokens=59,
                       input_tokens_details=dict(cached_tokens=12), output_tokens_details=dict(reasoning_tokens=2)),
            output=[dict(type='message', id='fixture-message', role='assistant',
                status='completed', content=[dict(type='output_text', text=RECOVERED, annotations=[])])]))
    code = 'rate_limit_exceeded' if MODE == 'busy' else 'insufficient_quota'
    return httpx2.Response(429, json={'error': {'code': code, 'type': code, 'message': PROVIDER_TEXT}})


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
        options = dict(api_key='offline-placeholder', transport=httpx2.MockTransport(provider_response))
        with (patch.dict(os.environ, OPENAI_API_KEY='offline-placeholder'),
              patch('backend.desk_agent.async_client', new=partial(openai_usage.async_client, **options)),
              patch('backend.desk_orchestrator.async_client', new=partial(openai_usage.async_client, **options)),
              patch('backend.market_analysis_chat.async_client', new=partial(openai_usage.async_client, **options)),
              patch('backend.market_analysis_models.async_client', new=partial(openai_usage.async_client, **options)),
              patch('backend.watchlist_news.sync_client', new=partial(openai_usage.sync_client, **options)),
              patch('backend.voice.urlopen', new=voice_http_error)):
            service.save(['AAPL', 'MSFT'])
            await service.run_once()
            store = application.state.indicator_store
            watchlist_news.service.briefing(store.starred_charts(), database=store.path, manual=True)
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
