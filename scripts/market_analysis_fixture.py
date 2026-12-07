"""Scheduled mobile report fixture with fixed ET time and cutoff-probing bars."""
from contextlib import asynccontextmanager, closing
from datetime import datetime, timedelta
from statistics import fmean
from unittest.mock import patch
import asyncio
import json
import os
import sqlite3

import httpx2
from openai import AsyncOpenAI

from backend.observations import ObservationStore
from backend.main import app, lifespan
from backend.decision_provider import MODEL
from backend.decision_research import schedule
from backend.market_analysis import MarketAnalysis, build_report
from backend.market_analysis_models import MarketAnalysisModels
from backend.provider_history import MARKET_ZONE

NOW = datetime(2026,12,2,13,7,tzinfo=MARKET_ZONE)


class History:
    def __init__(self):
        self.history_slots = asyncio.Semaphore(4)
        self.sessions = schedule(NOW.date())

    def cached_rows(self, ticker, now):
        if ticker == 'PFE':
            return [], NOW
        bars = []
        shift = {'AAPL': 1.7, 'MSFT': 3.3}.get(ticker, 0)
        for index, (day, _, _) in enumerate(self.sessions):
            breakout = shift > 0 and '2026-11-23' <= day <= '2026-11-27'
            close = 50 + index * .1 + (shift if breakout else 0)
            opening = close + (.24 if index % 3 else -.26)
            bars.append(dict(date=day, open=opening, close=close, high=max(opening, close) + .2,
                             low=min(opening, close) - .18, volume=3000 if breakout else 1000))
        return bars, NOW


def intraday(symbols, interval):
    return {ticker:[dict(timestamp=NOW.replace(minute=50,hour=12).isoformat(), close=110 if ticker in DOWN else 144),
                    dict(timestamp=NOW.replace(minute=55,hour=12).isoformat(), close=NOON_PRICES.get(ticker, 145)),
                    dict(timestamp=NOW.replace(minute=0).isoformat(), close=999),
                    dict(timestamp=NOW.replace(minute=5).isoformat(), close=950)]
            for ticker in symbols}


DOWN = {'AMZN', 'NVDA'}
LEADERS = {'MSFT', 'AAPL'}
NOON_PRICES = {'AMZN': 111, 'NVDA': 111, 'MSFT': 126}


class DecisionProvider:
    name, model, mode, timeout = 'fixture', MODEL, 'controlled', 5

    def __init__(self):
        self.images = {}
        self.calls = []

    def post(self, body):
        intro, context, packet, image = body['input'][0]['content']
        facts = context['data']
        ticker = facts['ticker']
        assert 'completed regular-session weeks' in intro['text']
        assert facts['interval'] == '1w' and facts['visible_candles'] == 26
        assert facts['candle_timestamp'] == '2026-11-27T18:00:00Z'
        assert body['questions'][0]['name'] == 'chart_action'
        instructions = body['questions'][0]['instructions']
        assert all(term in instructions for term in ('Weinstein', 'O’Neil', 'Grimes', 'McDowell', 'Stage 4', 'Double-Barreled Action'))
        evidence = packet['data']
        assert evidence['stock_daily']['as_of'] == '2026-12-01T21:00:00+00:00'
        daily_rows, _ = History().cached_rows(ticker, NOW)
        closes = [row['close'] for row in daily_rows if row['date'] < NOW.date().isoformat()]
        plotted = evidence['weekly_chart_bars']
        for window in (50, 200):
            assert abs(evidence['stock_daily'][f'sma{window}'] - fmean(closes[-window:])) < 1e-10
            for point in (plotted[0], plotted[-1]):
                through_week = [row['close'] for row in daily_rows if row['date'] <= point['time']]
                assert abs(point[f'sma{window}'] - fmean(through_week[-window:])) < 1e-10
        assert evidence['stock_daily']['bar_volume'] == 1000
        if ticker == 'MSFT':
            assert evidence['stock_weekly']['bar_volume'] == 12000
            assert evidence['stock_weekly']['prior_4_week_mean_volume'] == 5000
            assert evidence['stock_weekly']['volume_vs_prior_4_weeks'] == 2.4
            assert evidence['relative_strength']['vs_benchmark_pct'] > 0
            assert evidence['relative_strength']['vs_sector_pct'] > 0
        self.calls.append(ticker)
        self.images[ticker] = image['image_url']
        choice = 'long' if ticker in LEADERS else 'short' if ticker in DOWN else 'wait'
        return dict(model=MODEL, answers=[dict(name='chart_action', type='choice', choice=choice)])


def summary_transport(provider, summaries, ticker_summaries, release, release_manual, release_ticker):
    def reply(body, text):
        return httpx2.Response(200, json=dict(id='resp_fixture', created_at=NOW.timestamp(), model=body['model'],
            object='response', status='completed', parallel_tool_calls=False, tool_choice='auto', tools=[],
            output=[dict(id='msg_fixture', type='message', role='assistant', status='completed',
                         content=[dict(type='output_text', text=text, annotations=[])])]))

    async def respond(request):
        body = json.loads(request.content)
        assert request.url.path == '/v1/responses' and body['store'] is False
        if 'text' not in body or 'format' not in body['text']:
            document, *history, query = body['input']
            facts = json.loads(document['content'].split('\n', 1)[1])
            assert facts['assessment']['summary'] and facts['slot'].startswith('2026-12-02')
            stocks = {row['ticker']: row for row in facts['ranked_tickers']}
            msft = stocks['MSFT']
            assert msft['chart_decision']['choice'] == 'long' and 'summary' not in msft
            if query['content'] == 'Which volume reading supported MSFT?':
                assert not history
                answer = f"MSFT weekly volume was {msft['weekly_evidence']['volume_vs_prior_4_weeks']} times its prior four-week mean."
            else:
                assert query['content'] == 'What did the agent decide for it?'
                assert len(history) == 2 and '2.4 times' in history[-1]['content']
                answer = 'The saved MSFT chart decision was long.'
            return reply(body, answer)
        if body['text']['format']['name'] == 'TickerSummary':
            evidence, image = body['input'][0]['content']
            stock = json.loads(evidence['text'])
            symbol = stock['ticker']
            assert stock['market_summary'] and stock['market_recommendation']
            assert image['image_url'] == provider.images[symbol]
            ticker_summaries.append(dict(ticker=symbol, cutoff=stock['cutoff']))
            if symbol in LEADERS:
                await release_ticker.wait()
                reading = 'Weekly candles broke above the prior range, and the daily close was above both SMAs.'
            else:
                reading = 'The daily close was above both SMAs, but the latest candle stayed within the prior range.'
            return reply(body, json.dumps(dict(ticker=symbol, summary=reading)))
        assert body['text']['format']['type'] == 'json_schema'
        assert all(term in body['instructions'] for term in ('Stage 1', 'Stage 4', 'Elliott Wave', 'inverted cup', 'head and shoulders'))
        properties = body['text']['format']['schema']['properties']
        assert set(properties) == {'sentences', 'recommendation'}
        sentences_schema = properties['sentences']
        assert (sentences_schema['minItems'], sentences_schema['maxItems'], sentences_schema['items']['maxLength']) == (1, 3, 120)
        overview, *parts = body['input'][0]['content']
        facts = json.loads(overview['text'])
        seen, included = [], []
        for part in parts:
            if part['type'] == 'input_text':
                ticker = json.loads(part['text'])
                seen.append(ticker['ticker'])
                if ticker['ticker'] == 'MSFT':
                    assert ticker['stock_daily']['sma200'] > 0
                    assert ticker['stock_weekly']['volume_vs_prior_4_weeks'] == 2.4
                    assert ticker['chart_decision'] == 'long'
                elif ticker['ticker'] == 'AAPL':
                    assert ticker['chart_decision'] == 'wait' and ticker['chart_wait_reason'] == 'entry_range_unconfirmed'
                elif ticker['ticker'] in DOWN:
                    assert ticker['chart_decision'] == 'wait' and ticker['chart_wait_reason'] == 'weekly_breakdown_unconfirmed'
            else:
                symbol = ticker['ticker']
                assert ticker['chart_included'] and ticker['chart_decision'] in ('long', 'short', 'wait')
                assert part['image_url'] == provider.images[symbol]
                included.append(symbol)
        assert set(included) == set(seen) - {'PFE'}
        summaries.append(dict(cutoff=facts['slot'], breadth=facts['breadth'], images=included, tickers=seen))
        if datetime.fromisoformat(facts['slot']) >= NOW:
            await release_manual.wait()
        if 'MSFT' in included:
            await release.wait()
            assert facts['breadth'] == dict(up=12, down=2, flat=0, unquoted=1)
            recommendation = 'review_longs'
            sentences = ['Most watched stocks advanced and SPY’s weekly trend was supportive.',
                         'MSFT and AAPL led the breakout screen with Stage 2 characteristics.',
                         'AMZN and NVDA weakened during the session.']
        else:
            assert facts['breadth'] == dict(up=2, down=0, flat=0, unquoted=0)
            recommendation = 'wait'
            sentences = ['Both stocks advanced during the session.', 'Their weekly charts still lack a confirmed breakout.']
        result = dict(recommendation=recommendation, sentences=sentences)
        return reply(body, json.dumps(result))

    def client(**options):
        return AsyncOpenAI(api_key='fixture', base_url='https://api.openai.com/v1',
                           http_client=httpx2.AsyncClient(transport=httpx2.MockTransport(respond)), **options)
    return client


@asynccontextmanager
async def controlled(application):
    with ObservationStore(os.environ['ARBITRADE_DATABASE']):
        pass
    provider = application.state.classroom_provider = DecisionProvider()
    summaries = application.state.summary_calls = []
    ticker_summaries = application.state.ticker_summary_calls = []
    release = application.state.release_summary = asyncio.Event()
    release_manual = application.state.release_manual = asyncio.Event()
    release_ticker = application.state.release_ticker_summary = asyncio.Event()
    application.state.analysis_now = NOW
    application.state.fail_manual = False
    async with lifespan(application):
        history = History()

        def clock():
            return application.state.analysis_now

        async def build(tickers, slot):
            if slot >= NOW and application.state.fail_manual:
                raise RuntimeError('Controlled manual build failure')
            return await build_report(history, tickers, slot, clock=clock, fetch_bars=intraday)

        service = application.state.market_analysis = MarketAnalysis(application.state.indicator_store.path, build,
            models=MarketAnalysisModels(application.state.classroom_decisions), clock=clock)
        with patch('openai.AsyncOpenAI', new=summary_transport(provider, summaries, ticker_summaries,
                                                              release, release_manual, release_ticker)):
            task = asyncio.create_task(service.run())
            try:
                yield
            finally:
                task.cancel()
                await asyncio.gather(task, return_exceptions=True)


@app.post('/fixture/market-analysis/release')
async def release_summary():
    app.state.release_summary.set()
    app.state.release_manual.set()
    return dict(released=True)


@app.post('/fixture/market-analysis/manual')
async def prepare_manual(fail: bool = False):
    app.state.analysis_now += timedelta(minutes=1)
    app.state.fail_manual = fail
    app.state.release_manual.clear()
    return dict(cutoff=app.state.analysis_now.isoformat(timespec='microseconds'))


@app.post('/fixture/market-analysis/release-ticker')
async def release_ticker_summary():
    app.state.release_ticker_summary.set()
    return dict(released=True)


@app.get('/fixture/market-analysis/audit')
def audit():
    with closing(sqlite3.connect(app.state.indicator_store.path)) as db:
        saved = [json.loads(row[0]) for row in db.execute('SELECT result_json FROM classroom_decisions')]
        reports = [json.loads(row[0]) for row in db.execute('SELECT body FROM market_reports ORDER BY rowid')]
    return dict(decisions=app.state.classroom_provider.calls, summaries=app.state.summary_calls,
                ticker_summaries=app.state.ticker_summary_calls,
                reports=[dict(slot=row['slot'], trigger=row.get('trigger'),
                              summary=(row.get('analysis') or {}).get('summary')) for row in reports],
                saved=[dict(ticker=row['context']['ticker'], id=row['id'], eligible=row['paper_order_eligible'],
                            choice=row['choice'], model_choice=row['answer']['choice'] if row['answer'] else None,
                            evidence=row.get('market_evidence')) for row in saved])


app.router.lifespan_context = controlled
