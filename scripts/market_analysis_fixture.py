"""Scheduled mobile report fixture with fixed ET time and cutoff-probing bars."""
from contextlib import asynccontextmanager, closing
from hashlib import sha256
from base64 import b64decode
from datetime import datetime, timedelta
from statistics import fmean
from unittest.mock import patch
import asyncio
import json
import os
import sqlite3

import httpx2
from backend.openai_usage import async_client

from backend.observations import ObservationStore
from backend.main import app, lifespan
from backend.decision_provider import MODEL
from backend.decision_research import schedule
from backend.market_analysis import MarketAnalysis, build_report
from backend.market_analysis_models import MarketAnalysisModels
from backend.provider_history import MARKET_ZONE
from backend.trading_guidance import TRADING_GUIDANCE
from backend.voice import configuration as voice_configuration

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
            # A prior ceiling and a pullback near the weekly average precede the test breakout.
            if ticker == 'MSFT' and day == '2026-10-16':
                bars[-1]['high'] = 124.74
            if ticker == 'MSFT' and day == '2026-10-30':
                bars[-1]['low'] = 118.26
        return bars, NOW


def intraday(symbols, interval):
    return {ticker:[dict(timestamp=NOW.replace(minute=50,hour=12).isoformat(), close=110 if ticker in DOWN else 144),
                    dict(timestamp=NOW.replace(minute=55,hour=12).isoformat(), close=NOON_PRICES.get(ticker, 145)),
                    dict(timestamp=NOW.replace(minute=0).isoformat(), close=999),
                    dict(timestamp=NOW.replace(minute=5).isoformat(), close=950)]
            for ticker in symbols}


def chart_minutes(tickers):
    from datetime import timedelta
    start = NOW.replace(hour=9, minute=30)
    return {ticker:[dict(timestamp=(start+timedelta(minutes=i)).isoformat(), open=100+i/100, high=101+i/100,
                         low=99+i/100, close=100.5+i/100, volume=10) for i in range(240)] for ticker in tickers}


DOWN = {'AMZN', 'NVDA'}
LEADERS = {'MSFT', 'AAPL'}
NOON_PRICES = {'AMZN': 111, 'NVDA': 111, 'MSFT': 126}


class DecisionProvider:
    name, model, mode, timeout = 'fixture', MODEL, 'controlled', 5

    def __init__(self):
        self.images = {}
        self.chart_readings = {}
        self.calls = []

    def post(self, body):
        intro, context, packet, *views = body['input'][0]['content']
        assert [json.loads(part['text'])['timeframe'] for part in views[::2]] == ['1w', '1d']
        assert [part['type'] for part in views] == ['input_text', 'input_image'] * 2
        assert all(json.loads(part['text'])['volume_coverage'] > 0 for part in views[::2])
        facts = context['data']
        ticker = facts['ticker']
        assert 'completed regular-session weeks' in intro['text']
        assert 'volume_status' not in facts
        assert facts['interval'] == '1w' and facts['visible_candles'] == 26
        assert facts['candle_timestamp'] == '2026-11-27T18:00:00Z'
        assert body['questions'][0]['name'] == 'chart_action'
        instructions = body['questions'][0]['instructions']
        assert TRADING_GUIDANCE in instructions
        assert all(term in instructions for term in ('Weinstein', 'O’Neil', 'Grimes', 'McDowell', 'Stage 4', 'Double-Barreled Action',
            'regular cup and handle', 'inverted cup and handle', 'regular head and shoulders', 'inverse head and shoulders',
            'completed close above its pivot or neckline', 'completed close below its support or neckline'))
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
            setup = evidence['weekly_setups']['long']
            assert setup['status'] == 'retested' and setup['observed_on'] == '2026-11-27' and setup['status_on'] == '2026-12-01'
            assert setup['pivot'] == 124.74 and abs(setup['invalidation'] - 118.26) < 1e-8
            assert evidence['stock_weekly']['bar_volume'] == 12000
            assert evidence['stock_weekly']['prior_4_week_mean_volume'] == 5000
            assert evidence['stock_weekly']['volume_vs_prior_4_weeks'] == 2.4
            assert evidence['relative_strength']['vs_benchmark_pct'] > 0
            assert evidence['relative_strength']['vs_sector_pct'] > 0
        self.calls.append(ticker)
        self.chart_readings[ticker] = [json.loads(part['text']) for part in views[::2]]
        self.images[ticker] = [part['image_url'] for part in views[1::2]]
        choice = 'long' if ticker in LEADERS else 'short' if ticker in DOWN else 'wait'
        return dict(model=MODEL, answers=[dict(name='chart_action', type='choice', choice=choice)])


class ReportVoiceProvider:
    mode = 'mocked'

    def create(self, sdp, record, *, report):
        assert record is None
        assert report['findings']['slot'].startswith('2026-12-02')
        assert any(row['ticker'] == 'MSFT' for row in report['findings']['ranked_tickers'])
        assert '2.4 times' in report['typed_history'][-1]['content']
        session = voice_configuration(None, report=report)
        assert 'for market facts at the saved cutoff' in session['instructions']
        assert [tool['name'] for tool in session['delegation']['responses']['tools']] == [
            'inspect_chart', 'ask_company_research', 'ask_trade_strategist']
        return dict(session=dict(id='live_mock_market_report'),
                    transport=dict(type='webrtc', sdp='v=0\r\nmock-answer'))


async def specialist(request, decisions):
    assert request.data_mode == 'live' and request.conversation_id is None and request.capture is None
    if request.agent == 'stock_research':
        assert request.ticker == 'MSFT' and 'earnings' in request.question
        return dict(status='ok', answer='The MSFT quarter ended September 30.', tool_results=[
            dict(name='get_reported_earnings', result=dict(status='ok', ticker='MSFT',
                quarter=dict(period_end='2026-09-30'),
                sources=[dict(title='MSFT fixture 10-Q', filed_on='2026-10-29',
                              url='https://www.sec.gov/Archives/msft-fixture.htm')]))])
    assert request.agent == 'trade_strategist' and 'Weinstein' in request.question
    return dict(status='ok', answer='Weinstein looks for breakout confirmation. [1]', citations=[
        dict(title='Secrets for Profiting in Bull and Bear Markets', author='Stan Weinstein', locator='Fixture p. 42')])


def summary_transport(provider, summaries, ticker_summaries, release, release_manual, release_ticker):
    def reply(body, text):
        return httpx2.Response(200, json=dict(id='resp_fixture', created_at=NOW.timestamp(), model=body['model'],
            object='response', status='completed', parallel_tool_calls=False, tool_choice='auto', tools=[],
            output=[dict(id='msg_fixture', type='message', role='assistant', status='completed',
                         content=[dict(type='output_text', text=text, annotations=[])])]))

    def call(body, name, **arguments):
        result = reply(body, '').json()
        result['output'] = [dict(type='function_call', name=name, call_id=name,
            id='fc_' + name, arguments=json.dumps(arguments))]
        return httpx2.Response(200, json=result)

    async def respond(request):
        body = json.loads(request.content)
        assert request.url.path == '/v1/responses' and body['store'] is False
        assert TRADING_GUIDANCE in body['instructions']
        if 'text' not in body or 'format' not in body['text']:
            assert 'Lead with the direct answer' in body['instructions']
            assert 'Markdown bullets' in body['instructions']
            document, *history, query = body['input']
            facts = json.loads(document['content'].split('\n', 1)[1])
            assert facts['assessment']['summary'] and facts['slot'].startswith('2026-12-02')
            stocks = {row['ticker']: row for row in facts['ranked_tickers']}
            msft = stocks['MSFT']
            assert msft['chart_decision']['choice'] == 'long' and 'summary' not in msft
            assert msft['weekly_setups']['long']['retest_relative_volume'] == .4
            assert body['tools'][0]['name'] == 'inspect_chart'
            if query.get('type') == 'function_call_output':
                if query['call_id'] == 'ask_company_research':
                    evidence = json.loads(query['output'][0]['text'])
                    assert evidence['ticker'] == 'MSFT' and evidence['looked_up_at']
                    assert evidence['evidence'][0]['quarter']['period_end'] == '2026-09-30'
                    return call(body, 'ask_trade_strategist', question='How does Weinstein confirm a breakout?')
                if query['call_id'] == 'ask_trade_strategist':
                    evidence = json.loads(query['output'][0]['text'])
                    assert evidence['sources'][0]['detail'] == 'Stan Weinstein · Fixture p. 42'
                    return reply(body, 'The saved MSFT chart decision was long. The latest lookup found a September 30 quarter. '
                                 'Weinstein looks for breakout confirmation.')
                evidence, image = query['output']
                assert image['type'] == 'input_image' and image['image_url'].startswith('data:image/png;base64,')
                reading = json.loads(evidence['text'])
                assert reading['volume_multiple'] == 2.4 and reading['status'] == 'ok'
                answer = 'MSFT weekly volume was 2.4 times its prior four-week mean.'
            elif query['content'] == 'Which volume reading supported MSFT?':
                assert not history
                return call(body, 'inspect_chart', ticker='MSFT', timeframe='1w', focus='Check volume.')
            elif query['content'] == 'Check MSFT earnings and apply Weinstein’s breakout rules.':
                assert [tool['name'] for tool in body['tools']] == [
                    'inspect_chart', 'ask_company_research', 'ask_trade_strategist']
                return call(body, 'ask_company_research', ticker='MSFT', question='What were the latest MSFT earnings?')
            else:
                assert query['content'] == 'What did the agent decide for it?'
                assert len(history) == 3 and '2.4 times' in history[1]['content']
                captions = json.loads(history[2]['content'].split('\n', 1)[1])
                assert captions[0] == dict(speaker='You', text='Which stock were we discussing?')
                assert captions[1] == dict(speaker='Assistant', text='We were discussing MSFT in this report.')
                answer = 'The saved MSFT chart decision was **long**.'
            return reply(body, answer)
        if body['text']['format']['name'] == 'TickerSummary':
            evidence, *views = body['input'][0]['content']
            assert len(views) == 4
            stock = json.loads(evidence['text'])
            symbol = stock['ticker']
            assert 'market_summary' not in stock and 'market_trend' not in stock['available_highlights']
            if symbol in provider.images:
                assert [part['image_url'] for part in views[1::2]] == provider.images[symbol]
            ticker_summaries.append(dict(ticker=symbol, cutoff=stock['cutoff']))
            if symbol in LEADERS:
                await release_ticker.wait()
            assert 'resistance' in stock['available_highlights']
            return reply(body, json.dumps(dict(ticker=symbol, highlights=['resistance', 'weekly_volume'],
                                              possible_pattern=None)))
        assert body['text']['format']['type'] == 'json_schema'
        assert all(term in body['instructions'] for term in ('Stage 1', 'Stage 4', 'Elliott Wave', 'inverted cup', 'head and shoulders'))
        properties = body['text']['format']['schema']['properties']
        assert set(properties) == {'sentences', 'recommendation'}
        sentences_schema = properties['sentences']
        assert (sentences_schema['minItems'], sentences_schema['maxItems'], sentences_schema['items']['maxLength']) == (1, 3, 120)
        overview, *parts = body['input'][0]['content']
        facts = json.loads(overview['text'])
        manual = datetime.fromisoformat(facts['slot']) >= NOW
        if manual and os.environ.get('ARBITRADE_SCHEDULE_SMOKE') == '1':
            await release_manual.wait()
            return reply(body, json.dumps(dict(recommendation='wait', sentences=[
                'The report reviews the latest completed chart evidence.',
            ])))
        seen, included = [], []
        for part in parts:
            assert part['type'] == 'input_text'
            ticker = json.loads(part['text'])
            symbol = ticker['ticker']
            seen.append(symbol)
            assert 'weekly_chart_bars' not in ticker
            if ticker['chart_status'] == 'valid':
                included.append(symbol)
            if symbol == 'MSFT':
                assert ticker['weekly_volume_multiple'] == 2.4
                assert ticker['entry_reading']['side'] == 'long'
                assert ticker['chart_decision'] == 'long'
            elif symbol == 'AAPL' or symbol in DOWN:
                assert ticker['chart_decision'] == 'wait' and ticker['entry_reading']['side'] == 'wait'
        assert set(included) == set(seen) - {'PFE'}
        summaries.append(dict(cutoff=facts['slot'], breadth=facts['breadth'], assessed=included, tickers=seen))
        if manual:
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

    def client(feature, stage, **options):
        return async_client(feature, stage, api_key='fixture', transport=httpx2.MockTransport(respond), **options)
    return client


@asynccontextmanager
async def controlled(application):
    with ObservationStore(os.environ['ARBITRADE_DATABASE']):
        pass
    provider = application.state.classroom_provider = DecisionProvider()
    application.state.voice_provider = ReportVoiceProvider()
    summaries = application.state.summary_calls = []
    ticker_summaries = application.state.ticker_summary_calls = []
    release = application.state.release_summary = asyncio.Event()
    release_manual = application.state.release_manual = asyncio.Event()
    release_ticker = application.state.release_ticker_summary = asyncio.Event()
    application.state.analysis_now = NOW
    application.state.fail_manual = False

    def clock():
        return application.state.analysis_now

    application.state.report_image_clock = clock
    async with lifespan(application):
        history = History()

        async def build(tickers, slot):
            if slot >= NOW and application.state.fail_manual:
                raise RuntimeError('Controlled manual build failure')
            return await build_report(history, tickers, slot, clock=clock, fetch_bars=intraday, fetch_minutes=chart_minutes)

        service = application.state.market_analysis = MarketAnalysis(application.state.indicator_store.path, build,
            models=MarketAnalysisModels(application.state.classroom_decisions), clock=clock)
        client = summary_transport(provider, summaries, ticker_summaries, release, release_manual, release_ticker)
        with (patch('backend.market_analysis_models.async_client', new=client),
              patch('backend.market_analysis_chat.async_client', new=client),
              patch('backend.desk_agent.run_desk_agent', new=specialist)):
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


@app.post('/fixture/market-analysis/image-deadline')
def reach_image_deadline():
    from backend.report_image_retention import image_deadline
    service = app.state.market_analysis
    state = service.state()
    service.save(state['tickers'], schedule_enabled=False)
    app.state.analysis_now = image_deadline(state['report']['slot'])
    return {'now': app.state.analysis_now.isoformat()}


@app.get('/fixture/market-analysis/image-storage')
def image_storage():
    with closing(sqlite3.connect(app.state.indicator_store.path)) as db:
        reports = db.execute("""SELECT count(*) FROM market_reports WHERE instr(body, '"view_images":') > 0""").fetchone()[0]
        captures = db.execute("""SELECT count(*) FROM classroom_decisions WHERE length(png) > 0
            AND json_type(result_json, '$.market_evidence') = 'object'""").fetchone()[0]
    return dict(reports=reports, captures=captures)


@app.get('/fixture/market-analysis/audit')
def audit():
    with closing(sqlite3.connect(app.state.indicator_store.path)) as db:
        saved = [json.loads(row[0]) for row in db.execute('SELECT result_json FROM classroom_decisions')]
        reports = [json.loads(row[0]) for row in db.execute('SELECT body FROM market_reports ORDER BY rowid')]
        chats = [dict(scope=json.loads(scope), question=question, answer=answer) for scope, question, answer in
                 db.execute('SELECT scope, question, answer FROM desk_chat_turns ORDER BY rowid')]
    images = dict(app.state.classroom_provider.images)
    readings = dict(app.state.classroom_provider.chart_readings)
    for report in reports:
        for row in report['entries']:
            views = (row.get('chart_decision') or {}).get('view_images')
            if views and row['ticker'] not in images:
                images[row['ticker']] = [views[frame] for frame in ('1w', '1d')]
    for row in saved:
        if row['model_call_kind'] == 'entry_rules':
            readings[row['context']['ticker']] = row['chart_readings']
    hashes = {ticker: [sha256(b64decode(url.split(',', 1)[1])).hexdigest() for url in urls]
              for ticker, urls in images.items()}
    return dict(decision_image_hashes=hashes, decision_chart_readings=readings,
                decisions=app.state.classroom_provider.calls, summaries=app.state.summary_calls,
                ticker_summaries=app.state.ticker_summary_calls,
                chats=chats,
                reports=[dict(slot=row['slot'], trigger=row.get('trigger'),
                              summary=(row.get('analysis') or {}).get('summary')) for row in reports],
                saved=[dict(ticker=row['context']['ticker'], id=row['id'], eligible=row['paper_order_eligible'],
                            choice=row['choice'], model_choice=row['answer']['choice'] if row['answer'] else None,
                            evidence=row.get('market_evidence')) for row in saved])


app.router.lifespan_context = controlled
