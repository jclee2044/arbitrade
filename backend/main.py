"""Local FastAPI transport for Arbitrade."""

import asyncio
import json
import logging
import os
import sqlite3
from pathlib import Path
from contextlib import asynccontextmanager, suppress
from datetime import UTC, datetime
from functools import lru_cache, partial
from hashlib import sha256
from typing import Annotated, Any, Literal

from pydantic import BaseModel

from backend.paper import PaperBroker, RequestConflict, stock_quote
from backend.decisions import DecisionService
from backend.desk_agent import DeskAgentRequest, run_desk_agent
from dotenv import load_dotenv

from fastapi import FastAPI, Header, HTTPException, WebSocket, WebSocketDisconnect, Response

from backend.backtest_api import router as backtest_router, update_loop as update_backtests
from backend.daily_history import daily_history
from backend.chart_alerts import ChartAlerts, router as chart_alerts_router
from backend.daily_strategy import Mode, Variant, StrategySelection, backtest
from backend.classroom_decisions import ChartCapture
from backend import report_image_retention
from backend.decision_provider import ProviderFailure
from backend.openai_billing import API_LIMIT_REACHED
from backend.openai_usage import operation
from backend.market_analysis import MarketAnalysis, build_report, router as market_analysis_router
from backend.market_analysis_models import MarketAnalysisModels
from backend.decision_research import DecisionResearch, router as decision_research_router
from backend.dictation import router as dictation_router
from backend.history import history_response
from backend.indicators import indicator_batch, with_averages, validate_windows, DEFAULT_SHORT, DEFAULT_LONG, indicator_types, configured_indicators
from backend.indicator_store import IndicatorStore, DEFAULT_CONFIG_DATABASE

from backend.replay import Replay, selections
from backend.live import LiveFeed, LiveSubscriptions
from backend.provider_history import MARKET_ZONE, ProviderHistory
from backend.relative_strength import RelativeStrengthHistory
from backend.snapshot_cache import SnapshotCache
from backend.skills import router as skills_router
from backend.chart_pages import compact_page, compact_update, live_page, older_page, page_status
from backend.observations import DEFAULT_DATABASE
from backend.watchlist_symbols import lookup_instrument_name, valid_chart_symbol
from backend.watchlist_stream import WatchlistStream
from backend.watchlist_quotes import WatchlistQuotes, router as watchlist_router
from backend.watchlist_news import router as watchlist_news_router
from backend.timeframes import Frame, TIMEFRAMES
from backend.voice import VoiceOffer, VoiceChartRequest
from backend.stock_research_voice import ResearchVoiceLookup, research_calls
from backend.chart_inspection import inspect_chart, visible_cutoff


async def track_live_paper(application):
    broker = application.state.paper
    while True:
        try:
            with suppress(TimeoutError):
                await asyncio.wait_for(application.state.paper_wakeup.wait(), timeout=1)
            application.state.paper_wakeup.clear()
            await asyncio.to_thread(application.state.automation.tick)
            symbols = await asyncio.to_thread(broker.tracked_symbols)
            await application.state.subscriptions.track_paper(symbols)
        except (OSError, sqlite3.Error, ValueError) as error:
            logging.getLogger(__name__).warning('Paper tracking will retry: %s', type(error).__name__)


@asynccontextmanager
async def lifespan(app):
    # Backend only: existing process environment takes precedence; never log values.
    load_dotenv(Path(__file__).resolve().parent.parent / '.env', override=False, interpolate=False)
    # Compatibility for existing installations; root and process settings take precedence.
    load_dotenv(Path(__file__).resolve().parent / '.env', override=False, interpolate=False)
    app.state.indicator_store = IndicatorStore(os.environ.get('ARBITRADE_CONFIG_DATABASE', str(DEFAULT_CONFIG_DATABASE)))
    app.state.feed = LiveFeed(Path(os.environ.get('ARBITRADE_DATABASE', str(DEFAULT_DATABASE))))
    setup_paper(app, background=True)
    enabled = os.environ.get('ARBITRADE_LIVE_FEED', 'on').lower() not in {'off', '0', 'false'}
    app.state.decision_research = DecisionResearch(app.state.feed.database, enabled=enabled)
    app.state.watchlist_quotes = WatchlistQuotes(app.state.feed.database.with_suffix('.watchlist.json'), enabled=enabled)
    if enabled:
        app.state.feed.history = ProviderHistory(app.state.feed.database.with_suffix('.history.json'),
                                                 background=True, extended_hours=True)
        app.state.relative_strength = RelativeStrengthHistory(app.state.feed.database)
        await app.state.feed.start()
        app.state.relative_strength.benchmark.refresh(datetime.now(UTC))
        quotes = app.state.watchlist_quotes
        quotes.stream = WatchlistStream(quotes.accept_tick, on_connection=quotes.set_connected)
        quotes.set_connected(False)
    else:
        app.state.feed.status = 'disabled'
    market_models = MarketAnalysisModels(app.state.classroom_decisions) if enabled and os.environ.get('OPENAI_API_KEY') else None
    alerts = app.state.chart_alerts
    reports = app.state.market_analysis = MarketAnalysis(app.state.indicator_store.path,
        lambda tickers, slot: build_report(app.state.decision_research, tickers, slot, paper_path=app.state.paper.path),
        models=market_models,
        enabled=enabled, alerts=alerts)
    await asyncio.to_thread(report_image_retention.prepare_cleanup, reports.path)
    retention_clock = app.state.classroom_decisions.clock
    next_expiry = await asyncio.to_thread(report_image_retention.cleanup, reports.path, retention_clock())
    image_worker = asyncio.create_task(report_image_retention.maintain_images(reports.path, retention_clock, next_expiry))
    report_worker = asyncio.create_task(reports.run()) if enabled else None
    alert_worker = asyncio.create_task(alerts.run(app.state.subscriptions)) if enabled and alerts is not None else None
    backtest_worker = asyncio.create_task(update_backtests(app.state.feed.database, app.state.indicator_store.path)) if enabled else None
    worker = None
    logging.getLogger('uvicorn.error').info('OpenAI usage tracing ready')
    try:
        await app.state.subscriptions.track_paper(app.state.paper.tracked_symbols())
        worker = asyncio.create_task(track_live_paper(app))
        yield
    finally:
        try:
            image_worker.cancel()
            with suppress(asyncio.CancelledError):
                await image_worker
            if backtest_worker is not None:
                backtest_worker.cancel()
                with suppress(asyncio.CancelledError):
                    await backtest_worker
            if alert_worker is not None:
                alert_worker.cancel()
                with suppress(asyncio.CancelledError):
                    await alert_worker
            if report_worker is not None:
                report_worker.cancel()
                with suppress(asyncio.CancelledError):
                    await report_worker
            if worker is not None:
                worker.cancel()
                with suppress(asyncio.CancelledError):
                    await worker
        finally:
            app.state.watchlist_quotes.stop()
            if app.state.watchlist_quotes.stream is not None:
                await app.state.watchlist_quotes.stream.stop()
            await app.state.subscriptions.stop()


app = FastAPI(title="arbitrade", lifespan=lifespan)
app.include_router(backtest_router)
app.include_router(market_analysis_router)
app.include_router(watchlist_router)
app.include_router(watchlist_news_router)
app.include_router(decision_research_router)
app.include_router(dictation_router)
app.include_router(chart_alerts_router)
app.include_router(skills_router)


@app.get("/api/health")
def health() -> dict[str, str]:
    return {"status": "ok"}


@app.get('/api/starred-charts')
def starred_charts() -> list[str]:
    return app.state.indicator_store.starred_charts()


@app.post('/api/starred-charts/import')
def import_starred_charts(symbols: list[str]) -> list[str]:
    return app.state.indicator_store.starred_charts(legacy=[symbol for symbol in symbols if valid_chart_symbol(symbol)])


class StarredChartChange(BaseModel):
    starred: bool


@app.put('/api/starred-charts/{symbol}')
def set_starred_chart(symbol: str, change: StarredChartChange) -> list[str]:
    if not valid_chart_symbol(symbol):
        raise HTTPException(status_code=422, detail='Enter a valid ticker')
    return app.state.indicator_store.starred_charts(change=(symbol, change.starred))


@app.get('/api/instrument-name')
def instrument_name(symbol: str) -> dict[str, str | None]:
    symbol = symbol.strip().upper()
    if not valid_chart_symbol(symbol):
        raise HTTPException(status_code=422, detail='Enter a valid ticker')
    try:
        return {'name': lookup_instrument_name(symbol)}
    except Exception as error:
        raise HTTPException(status_code=503, detail='Instrument name unavailable') from error


@app.get("/api/history")
@indicator_batch()
def history(
    symbol: str = 'AAPL',
    timeframe: Frame = '1m',
    as_of: datetime | None = None,
    source: Literal['sample', 'observations'] = 'sample',
    calendar: str | None = None,
    include_status: bool = False,
    short_window: int = DEFAULT_SHORT,
    long_window: int = DEFAULT_LONG,
):
    try:
        result = history_response(symbol, timeframe, as_of=as_of, source=source, calendar=calendar,
                                  database=app.state.feed.database,
                                  short_window=short_window, long_window=long_window)
    except ValueError as error:
        raise HTTPException(status_code=422, detail=str(error)) from error
    except RuntimeError as error:
        raise HTTPException(status_code=503, detail=str(error)) from error
    return named_indicators(result, symbol, timeframe) if include_status else result['candles']


async def shared_snapshot(feed, key, build):
    if not hasattr(app.state, 'chart_snapshots'):
        app.state.chart_snapshots = SnapshotCache()
    return await app.state.chart_snapshots.get(feed, key, app.state.indicator_store, build)


@app.get('/api/watchlist/benchmark-weeks')
async def benchmark_weeks(as_of: datetime | None = None):
    """S&P 500 weekly closes for relative strength on the sector chart."""
    if as_of is not None:
        if as_of.tzinfo is None:
            raise HTTPException(status_code=422, detail='Supply an offset for replay time')
        reference = await asyncio.to_thread(history_response, '^GSPC', '1w', source='observations',
                                            database=app.state.feed.database, calendar='NASDAQ', as_of=as_of)
    else:
        subscriptions = app.state.subscriptions
        feed = await subscriptions.open_chart('^GSPC')
        try:
            reference = await asyncio.to_thread(feed.snapshot, '1w')
        finally:
            await subscriptions.close_chart('^GSPC')
    return [dict(timestamp=row['timestamp'], close=row['close'])
            for row, status in zip(reference['candles'], reference['coverage']) if status['complete']]


@app.get('/api/relative-strength')
def relative_strength(symbol: str, timeframe: str):
    if not valid_chart_symbol(symbol) or timeframe not in TIMEFRAMES:
        raise HTTPException(status_code=422, detail='Invalid chart symbol or timeframe')
    service = getattr(app.state, 'relative_strength', None)
    if service is None:
        return dict(status='unavailable', rows=[])
    subscriptions = app.state.subscriptions
    feed = subscriptions.default if symbol == subscriptions.default.symbol else subscriptions.feeds.get(symbol)
    return service.reference(getattr(feed, 'history', None), timeframe)


@app.websocket('/api/live')
async def live(websocket: WebSocket, paged: bool = False, oldest: str | None = None, symbol: str = 'AAPL', timeframe: str = '1m', matrix: bool = False,
               mobile_presets: bool = False, short_window: int = DEFAULT_SHORT, long_window: int = DEFAULT_LONG, incremental_pages: bool = False,
               compact: bool = False, revision: str | None = None):
    await websocket.accept()
    symbol = symbol.strip().upper()
    if not valid_chart_symbol(symbol) or timeframe not in TIMEFRAMES:
        await websocket.send_json({'type': 'error', 'error': 'Enter a valid ticker and timeframe'})
        await websocket.close(code=1008)
        return
    subscriptions = websocket.app.state.subscriptions
    feed = None
    changed = asyncio.Event()
    listener = (asyncio.get_running_loop(), changed)
    reader = None
    older_requested = False

    async def read_requests():
        nonlocal older_requested
        try:
            while True:
                request = await websocket.receive_json()
                if request == {'action': 'older'}:
                    older_requested = True
                changed.set()
        finally:
            changed.set()

    @indicator_batch()
    def live_snapshot(settings, source):
        snapshot = source(timeframe)
        averages = snapshot.get('moving_averages') or {}
        if (averages.get('short_window'), averages.get('long_window')) != (short_window, long_window):
            snapshot = with_averages(snapshot, short_window, long_window)
        history = getattr(feed, 'history', None)
        return named_indicators(snapshot, symbol, timeframe, source if matrix else None, settings=settings,
                                daily_averages=history.daily_averages if history else None)

    matrix = matrix or mobile_presets
    key = (symbol, timeframe, matrix, short_window, long_window, mobile_presets)

    async def prepare_page(full, oldest, extend=False):
        if not paged:
            return full
        page = live_page(full, oldest, extend)
        if not compact:
            return page
        candles = page['candles']
        bounds = (len(candles), candles[0]['timestamp'] if candles else None)
        cache = websocket.app.state.chart_snapshots
        token = cache.page_token(address, full['indicators'], bounds)
        if token is not None:
            return compact_page(page, token)
        compacted = await asyncio.to_thread(compact_page, page)
        cache.page_token(address, full['indicators'], bounds, compacted['revision'])
        return compacted

    try:
        validate_windows(short_window, long_window)
        feed = await subscriptions.open_chart(symbol)
        address = Path(feed.database).resolve(), key
        feed.chart_listeners.add(listener)
        if paged:
            reader = asyncio.create_task(read_requests())
        snapshot = await shared_snapshot(feed, key, live_snapshot)
        compact = compact and paged
        built_indicators = snapshot['indicators']
        snapshot = await prepare_page(snapshot, oldest)
        first = page_status(snapshot, 'validated') if compact and revision == snapshot['revision'] else snapshot
        await websocket.send_json(first)
        studies = ('moving_averages', 'indicators', 'presets')
        previous_studies = {key: snapshot[key] for key in studies}
        previous = {c['timestamp']: (c, s) for c, s in zip(snapshot['candles'], snapshot['coverage'])}
        while True:
            # Wake immediately on a durable quote or page request. The timeout
            # advances completion and upstream status during quiet markets.
            try:
                await asyncio.wait_for(changed.wait(), timeout=1)
            except TimeoutError:
                pass
            changed.clear()
            if reader is not None and reader.done():
                reader.result()
            extend, older_requested = older_requested, False
            previous_page = snapshot
            oldest = snapshot['candles'][0]['timestamp'] if snapshot['candles'] else None
            snapshot = await shared_snapshot(feed, key, live_snapshot)
            if compact and not extend and snapshot['indicators'] is built_indicators:
                # named_indicators creates a new list on every build. Identity
                # survives only a validated SnapshotCache hit on the same page.
                snapshot = dict(previous_page, feed=snapshot['feed'], as_of=snapshot['as_of'])
                await websocket.send_json(page_status(snapshot, 'status'))
                continue
            built_indicators = snapshot['indicators']
            snapshot = await prepare_page(snapshot, oldest, extend)
            if compact:
                packet = compact_update(snapshot, previous_page, extend, incremental_pages)
                if extend:
                    packet = dict(packet, older_ack=True)
                await websocket.send_json(packet)
                continue
            current = {c['timestamp']: (c, s) for c, s in zip(snapshot['candles'], snapshot['coverage'])}
            added = current.keys() - previous.keys()
            studies_sent = False
            if extend or previous.keys() - current.keys() or len(added) > 1:
                page = older_page(snapshot, previous_page) if extend and incremental_pages else snapshot
                await websocket.send_json(page)
                studies_sent = True
            else:
                for timestamp, (candle, completion) in current.items():
                    if previous.get(timestamp) != (candle, completion):
                        studies_sent = True
                        await websocket.send_json({
                            'type': 'candle', 'symbol': symbol, 'interval': timeframe,
                            'source': snapshot['source'], 'candle': candle,
                            'completion': completion, 'feed': snapshot['feed'],
                            **{key: snapshot[key] for key in studies},
                        })
            await websocket.send_json({
                'type': 'status', 'symbol': symbol, 'interval': timeframe,
                'source': snapshot['source'], 'feed': snapshot['feed'],
                **{key: snapshot[key] for key in studies if not studies_sent and snapshot[key] != previous_studies[key]},
            })
            previous_studies = {key: snapshot[key] for key in studies}
            previous = current
    except (WebSocketDisconnect, OSError):
        pass
    except (ValueError, RuntimeError) as error:
        await websocket.send_json({'type': 'error', 'error': str(error)})
        await websocket.close(code=1011)
    finally:
        if feed is not None:
            feed.chart_listeners.discard(listener)
            if reader is not None:
                reader.cancel()
                await asyncio.gather(reader, return_exceptions=True)
            await subscriptions.close_chart(symbol)


@app.get('/api/replay/selections')
def replay_selections():
    return selections(app.state.feed.database)


@app.websocket('/api/replay')
async def replay(websocket: WebSocket, symbol: str, start: str, end: str,
                 timeframe: str = '1m', calendar: str | None = None, matrix: bool = False, mobile_presets: bool = False,
                 short_window: int = DEFAULT_SHORT, long_window: int = DEFAULT_LONG):
    await websocket.accept()
    session = None
    try:
        if timeframe not in TIMEFRAMES:
            raise ValueError('Unsupported timeframe')
        session = Replay(websocket.app.state.feed.database, symbol, start, end, timeframe, calendar,
                         short_window=short_window, long_window=long_window)
        account_id = websocket.app.state.paper.create_account('replay', now=session.start)
        websocket.app.state.paper_replays[account_id] = session

        @indicator_batch()
        def replay_frame(command):
            nonlocal mobile_presets
            if command == {'action': 'next'}:
                before = session.position
                snapshot = session.step()
                if session.position > before:
                    row = session.events[session.position-1]
                    first = session.connection.execute('SELECT MIN(id) FROM receipts WHERE observation_id=?', (row[2],)).fetchone()[0]
                    # Complete bars value the prior holding before this receipt's fill.
                    minute_snapshot = session.minute_snapshot(quote_filter=stock_quote)
                    websocket.app.state.paper.mark_completed(account_id, minute_snapshot,
                        event_time=session.evaluation, receipt_id=row[0])
                    websocket.app.state.paper.observe(account_id, dict(receipt_id=row[0], observation_id=row[2],
                        received_at_utc=row[1], source_time_utc=row[6], payload=json.loads(row[7]),
                        supersedes=row[8], repeat=row[0] != first))
            elif isinstance(command, dict) and command.get('action') == 'refresh' and type(command.get('mobile_presets')) is bool:
                mobile_presets = command['mobile_presets']
                snapshot = session.snapshot()
            elif command == {'action': 'refresh'}:
                snapshot = session.snapshot()
            else:
                raise ValueError('Expected next or refresh replay action')
            snapshot = named_indicators(snapshot, symbol, timeframe, session.snapshot if matrix or mobile_presets else None, mobile=mobile_presets)
            snapshot['paper_account_id'] = account_id
            return snapshot

        await websocket.send_json(replay_frame({'action': 'refresh'}))
        while True:
            command = await websocket.receive_json()
            await websocket.send_json(replay_frame(command))
    except WebSocketDisconnect:
        pass
    except (ValueError, RuntimeError, OSError) as error:
        await websocket.send_json({'type': 'error', 'error': str(error)})
        await websocket.close(code=1008)
    finally:
        if session:
            if 'account_id' in locals():
                websocket.app.state.paper_replays.pop(account_id, None)
            session.close()


class IndicatorCreate(BaseModel):
    symbol: str = 'AAPL'
    timeframe: Frame = '1m'
    name: str
    type: str
    settings: dict


@indicator_batch()
def named_indicators(snapshot, symbol, timeframe, source_snapshot=None, *, settings=None, mobile=False,
                     daily_average=None, daily_averages=None):
    configured, presets = settings if settings is not None else app.state.indicator_store.snapshot_settings(
        symbol, timeframe, bool(source_snapshot), mobile=mobile)
    if source_snapshot:
        for frame in dict.fromkeys(item['timeframe'] for item in presets):
            items = [item for item in presets if item['timeframe'] == frame]
            if frame == '1d' and symbol == 'AAPL' and daily_averages is None and daily_average is None:
                daily = [i for i in items if i['settings']['window'] == 200]
                for item in daily:
                    item.update(rows=daily_history().overlay(item['type'] + '200', snapshot),
                                units='price', source='Frozen Yahoo daily research history')
                items = [i for i in items if i not in daily]
                if not items:
                    continue
            source = snapshot if frame == timeframe else source_snapshot(frame)
            daily = None
            if frame == '1d':
                if daily_averages:
                    daily = daily_averages(source)
                elif daily_average:
                    daily = partial(daily_average, source)
            for item in items:
                if daily:
                    rows = daily(item['type'], item['settings'])
                else:
                    rows = configured_indicators(source, [item])[0]['rows']
                if frame != timeframe:
                    # Sample the last known source close at each displayed candle's close.
                    completed = iter((status['interval_end'], row['value'])
                                     for status, row in zip(source['coverage'], rows) if row['value'] is not None)
                    following = next(completed, None)
                    value = None
                    rows = []
                    for bar in snapshot['coverage']:
                        cutoff = min(bar['interval_end'], snapshot['as_of'])
                        while following and following[0] <= cutoff:
                            _, value = following
                            following = next(completed, None)
                        rows.append(dict(timestamp=bar['timestamp'], value=value))
                item.update(rows=rows, units='price')
        return dict(snapshot, indicators=configured_indicators(snapshot, configured), presets=presets)
    return dict(snapshot, indicators=configured_indicators(snapshot, configured),
                presets=configured_indicators(snapshot, presets))


@app.get('/api/indicators/types')
def available_indicator_types():
    return indicator_types()


class PresetSelection(BaseModel):
    symbol: str
    timeframe: Frame
    enabled: bool


@app.get('/api/indicator-presets')
def active_presets(symbol: str = 'AAPL', timeframe: Frame = '1m', matrix: bool = False, mobile_presets: bool = False):
    try:
        if matrix or mobile_presets:
            return app.state.indicator_store.matrix_presets(symbol, mobile=mobile_presets)
        return app.state.indicator_store.presets(symbol, timeframe)
    except ValueError as error:
        raise HTTPException(status_code=422, detail=str(error)) from error


@app.put('/api/indicator-presets/{kind}/{period}')
def select_preset(kind: str, period: int, selection: PresetSelection, matrix: bool = False, mobile_presets: bool = False):
    try:
        saved = app.state.indicator_store.set_preset(selection.symbol, selection.timeframe, kind, period, selection.enabled, mobile=mobile_presets)
        return app.state.indicator_store.matrix_presets(selection.symbol) if matrix and not mobile_presets else saved
    except ValueError as error:
        raise HTTPException(status_code=422, detail=str(error)) from error


@app.get('/api/indicators')
def saved_indicators(symbol: str = 'AAPL', timeframe: Frame = '1m'):
    try:
        return app.state.indicator_store.list(symbol, timeframe)
    except ValueError as error:
        raise HTTPException(status_code=422, detail=str(error)) from error


@app.post('/api/indicators', status_code=201)
def create_indicator(configuration: IndicatorCreate):
    try:
        return app.state.indicator_store.create(configuration.symbol, configuration.timeframe,
                                                configuration.name, configuration.type, configuration.settings)
    except ValueError as error:
        raise HTTPException(status_code=422, detail=str(error)) from error
    except sqlite3.IntegrityError as error:
        raise HTTPException(status_code=409, detail='An indicator with this name already exists on this chart') from error


class IndicatorSettings(BaseModel):
    settings: dict


@app.patch('/api/indicators/{identifier}')
def update_indicator(identifier: int, configuration: IndicatorSettings):
    try:
        return app.state.indicator_store.update_settings(identifier, configuration.settings)
    except ValueError as error:
        raise HTTPException(status_code=422, detail=str(error)) from error


# Shared initialization also used by disposable fixture server lifespans.
def setup_paper(application, *, background=False):
    application.state.chart_alerts = ChartAlerts.if_available(application.state.indicator_store.path)
    broker = PaperBroker(application.state.indicator_store.path, application.state.feed.database,
                         clock=getattr(application.state, 'paper_clock', None),
                         order_size=int(os.environ.get('ARBITRADE_PAPER_ORDER_SIZE', '1')))
    broker.create_account('live')
    from backend.classroom_decisions import ClassroomDecisions
    application.state.classroom_decisions = ClassroomDecisions(broker.path,
        provider=getattr(application.state, 'classroom_provider', None), clock=getattr(application.state, 'report_image_clock', None))
    application.state.paper = broker
    application.state.paper_background = background
    application.state.subscriptions = LiveSubscriptions(application.state.feed)
    application.state.paper_replays = {}
    application.state.decisions = DecisionService(broker.path, broker.market, broker,
        provider=getattr(application.state, 'decision_provider', None))
    from backend.automation import AutomationService
    application.state.automation=AutomationService(broker,application.state.decisions,application.state.indicator_store)
    if background:
        wakeup = application.state.paper_wakeup = asyncio.Event()
        loop = asyncio.get_running_loop()
        application.state.feed.on_record = lambda: loop.call_soon_threadsafe(wakeup.set)
        wakeup.set()
    else:
        application.state.feed.on_record = application.state.automation.tick
        application.state.automation.tick()


class PaperRequest(BaseModel):
    model_config = {'extra': 'forbid'}
    account_id: str = 'live'
    request_id: str


class PaperAction(PaperRequest):
    action: str
    symbol: str = 'AAPL'
    quantity: Any = None
    order_type: Literal['market', 'limit', 'stop', 'stop_limit'] = 'market'
    limit_price: Any = None
    stop_price: Any = None
    protection: dict[str, Any] | None = None


@app.get('/api/paper/pnl-history')
def paper_pnl_history(account_id: str, symbol: str, before: int | None = None):
    try:
        return app.state.paper.pnl_page(account_id, symbol, before)
    except ValueError as error:
        raise HTTPException(status_code=422, detail=str(error)) from error


@app.get('/api/paper/account')
def paper_account(account_id: str = 'live', include_events: bool = False, include_pnl_history: bool = False):
    try:
        if account_id == 'live' and not app.state.paper_background:
            app.state.paper.catch_up_live()
        return app.state.paper.snapshot(account_id, include_events=include_events, include_pnl_history=include_pnl_history)
    except ValueError as error:
        raise HTTPException(status_code=422, detail=str(error)) from error


async def paper_request_context(account_id, *, receipt_boundary=False):
    broker = app.state.paper
    live = account_id == 'live'
    if live:
        await asyncio.to_thread(broker.catch_up_live)
    # Read replay ownership, virtual time and receipt on the WebSocket's event
    # loop. A concurrent Next or disconnect cannot split this snapshot.
    session = app.state.paper_replays.get(account_id)
    context = dict(submitted_at=session.evaluation if session else None,
                   accept_new=live or session is not None,
                   replay_symbol=session.symbol if session else None)
    if receipt_boundary:
        current = session.current if session else None
        context['after_receipt_id'] = (await asyncio.to_thread(broker.market_cursor) if live
                                       else (current or {}).get('receipt_id', 0))
    return context


async def paper_response(account_id, result, include_pnl_history):
    broker = app.state.paper
    if account_id == 'live':
        await app.state.subscriptions.track_paper(broker.tracked_symbols())
    return dict(result=result, state=await asyncio.to_thread(broker.snapshot, account_id, include_events=False, include_pnl_history=include_pnl_history))


@app.post('/api/paper/actions')
@app.post('/api/paper/v2/actions')
async def paper_action(request: PaperAction, include_pnl_history: bool = False):
    try:
        context = await paper_request_context(request.account_id, receipt_boundary=True)
        result = app.state.paper.execute(**request.model_dump(), **context)
        return await paper_response(request.account_id, result, include_pnl_history)
    except RequestConflict as error:
        raise HTTPException(status_code=409, detail=str(error)) from error
    except ValueError as error:
        raise HTTPException(status_code=422, detail=str(error)) from error


@app.post('/api/paper/orders/{order_id}/cancel')
async def cancel_paper_order(order_id: int, request: PaperRequest, include_pnl_history: bool = False):
    try:
        result = app.state.paper.cancel(**request.model_dump(), order_id=order_id,
                                       **(await paper_request_context(request.account_id)))
        return await paper_response(request.account_id, result, include_pnl_history)
    except RequestConflict as error:
        raise HTTPException(status_code=409, detail=str(error)) from error
    except ValueError as error:
        raise HTTPException(status_code=422, detail=str(error)) from error


class DecisionSnapshotRequest(BaseModel):
    account_id: str = 'live'
    symbol: str = 'AAPL'
    interval: Frame = '1m'
    candle_timestamp: str
    short_window: int = 20
    long_window: int = 50
    chart_start: str | None = None
    chart_end: str | None = None


class DecisionRequest(BaseModel):
    model_config = {'extra': 'forbid'}
    snapshot_id: str | None = None
    capture: dict | None = None


@app.post('/api/decision-snapshots', status_code=201)
async def create_decision_snapshot(request: DecisionSnapshotRequest):
    try:
        return app.state.decisions.freeze(**request.model_dump(),
            instances=app.state.indicator_store.chart_indicators(request.symbol,request.interval),
            replay=app.state.paper_replays.get(request.account_id))
    except ValueError as error:
        raise HTTPException(status_code=422, detail=str(error)) from error


@app.get('/api/decision-snapshots/{snapshot_id}')
def get_decision_snapshot(snapshot_id: str, include_records: bool = False):
    try:
        return app.state.decisions.get_snapshot(snapshot_id, evidence=include_records)
    except ValueError as error:
        raise HTTPException(status_code=404, detail=str(error)) from error


@app.post('/api/decisions')
async def create_decision(request: DecisionRequest):
    if request.snapshot_id is None and request.capture is not None:
        from pydantic import ValidationError
        try:
            capture = ChartCapture.model_validate(request.capture)
        except ValidationError:
            raise HTTPException(status_code=422, detail='Invalid chart capture context') from None
        try:
            from backend.investor_context import chart_evidence
            facts = (await chart_evidence(app.state.decision_research, app.state.classroom_decisions.path, capture)
                     if capture.data_mode == 'live' else None)
            return await app.state.classroom_decisions.decide(capture, investor_context=facts)
        except ProviderFailure as error:
            raise HTTPException(status_code=422, detail=error.code) from None
    if request.capture is not None:
        from backend.chart_decisions import decide_image
        return await decide_image(app.state.decisions,request.snapshot_id,request.capture)
    return await app.state.decisions.decide(request.snapshot_id)


@app.get('/api/decision-questions/chart')
def chart_questions():
    from backend.chart_decisions import questions
    return questions()


@lru_cache(maxsize=3)
def daily_backtest_payload(variant, day):
    # The strategy runs on a checksum-pinned dataset for this process's lifetime.
    body = json.dumps(backtest(variant, day), separators=(',', ':'), ensure_ascii=False,
                      allow_nan=False).encode()
    return body, '"' + sha256(body).hexdigest() + '"'


@app.get('/api/backtests/daily')
def daily_backtest(variant: Variant = 'baseline', if_none_match: Annotated[str | None, Header()] = None):
    try:
        body, tag = daily_backtest_payload(variant, datetime.now(MARKET_ZONE).date())
    except ProviderFailure as error:
        raise HTTPException(404, error.code) from error
    headers = {'ETag': tag, 'Cache-Control': 'private, no-cache'}
    if if_none_match and any(value.strip().removeprefix('W/') in ('*', tag)
                             for value in if_none_match.split(',')):
        return Response(status_code=304, headers=headers)
    return Response(body, media_type='application/json', headers=headers)


class StrategyDecisionRequest(BaseModel):
    model_config = {'extra': 'forbid'}
    capture: ChartCapture
    strategy: StrategySelection
    data_mode: Mode


@app.post('/api/decisions/strategy')
async def assess_strategy(request: StrategyDecisionRequest):
    try:
        return await app.state.classroom_decisions.decide(
            request.capture, data_mode=request.data_mode, strategy=request.strategy)
    except ProviderFailure as error:
        raise HTTPException(status_code=422, detail=error.code) from None


@app.post('/api/desk-agent')
async def desk_agent(request: DeskAgentRequest, response: Response):
    with operation('desk_chat'):
        result = await run_desk_agent(request, app.state.classroom_decisions, getattr(app.state, 'decision_research', None))
    response.status_code = {'not_found': 404, 'invalid_record': 409, 'unavailable': 503,
                            'provider_error': 502, 'timeout': 504}.get(result['status'], 200)
    if result['status'] != 'ok' and result.get('error_code') == API_LIMIT_REACHED:
        response.status_code = 429
    return result


@app.get('/api/decisions/{decision_id}/image')
def decision_image(decision_id: str):
    from contextlib import closing
    with closing(sqlite3.connect(app.state.decisions.path)) as c:
        row=c.execute('SELECT png FROM decision_images WHERE decision_id=?',(decision_id,)).fetchone()
    if not row or not row[0]:
        try:
            return Response(app.state.classroom_decisions.image(decision_id), media_type='image/png', headers={'Cache-Control':'no-store'})
        except ValueError:
            raise HTTPException(status_code=404, detail='No saved chart capture') from None
    return Response(row[0],media_type='image/png',headers={'Cache-Control':'no-store'})


@app.get('/api/decisions/{decision_id}')
def get_decision(decision_id: str):
    try:
        try:
            return app.state.classroom_decisions.get(decision_id)
        except ValueError:
            return app.state.decisions.get_decision(decision_id)
    except ValueError as error:
        raise HTTPException(status_code=404, detail=str(error)) from error


class AutomationStart(BaseModel):
    account_id: str='live'
    symbol: str='AAPL'
    interval: Frame='1m'
    short_window: int=20
    long_window: int=50
    run_only: bool=False
    request_id: str | None=None


class AutomationClaim(BaseModel):
    run_id: str
    candle_timestamp: str
    initial: bool=False


class AutomationCapture(BaseModel):
    capture: dict | None=None
    capture_error: str | None=None


@app.get('/api/paper/automation')
def automation_state(run_id: str | None=None):
    return app.state.automation.state(run_id)


@app.post('/api/paper/automation/start')
def automation_start(request: AutomationStart):
    try:return app.state.automation.start(**request.model_dump())
    except ValueError as e:raise HTTPException(status_code=422,detail=str(e)) from e


@app.post('/api/paper/automation/{run_id}/stop')
def automation_stop(run_id: str):
    return app.state.automation.stop(run_id)


@app.post('/api/paper/automation/claim')
def automation_claim(request: AutomationClaim):
    try:return app.state.automation.claim(**request.model_dump())
    except ValueError as e:raise HTTPException(status_code=422,detail=str(e)) from e


@app.post('/api/paper/automation/attempts/{attempt_id}/analyze')
async def automation_analyze(attempt_id: str,request: AutomationCapture):
    try:return await app.state.automation.analyze(attempt_id,**request.model_dump())
    except ValueError as e:raise HTTPException(status_code=422,detail=str(e)) from e


@app.post('/api/paper/automation/attempts/{attempt_id}/apply')
def automation_apply(attempt_id: str):
    try:return app.state.automation.apply(attempt_id)
    except ValueError as e:raise HTTPException(status_code=422,detail=str(e)) from e


@app.get('/api/voice/decisions')
def voice_decisions():
    from backend.voice import records
    return records(app.state.paper.path)


@app.get('/api/voice/decisions/{decision_id}')
def voice_decision(decision_id: str):
    from backend.voice import summary
    try:return summary(app.state.paper.path,decision_id)
    except ValueError as e:raise HTTPException(status_code=404,detail=str(e)) from e


@app.post('/api/voice/chart-inspection')
async def voice_chart_inspection(body: VoiceChartRequest):
    if body.report is not None:
        from backend.market_analysis_chat import load_chat_report
        report = await asyncio.to_thread(load_chat_report, app.state.market_analysis, body.report)
        return await inspect_chart(body.request, report=report)
    chart = body.chart
    cutoff = visible_cutoff(chart.captured_at, chart.recent_candles[-1].timestamp, chart.interval)
    return await inspect_chart(body.request, research=app.state.decision_research, cutoff=cutoff)


@app.post('/api/voice/research')
def voice_research_lookup(body: ResearchVoiceLookup, response: Response,
                          x_research_session: Annotated[str, Header(min_length=43, max_length=43)]):
    result = research_calls.lookup(x_research_session, body)
    if result is None:
        raise HTTPException(status_code=404, detail='Company Reporter voice session ended or expired')
    response.headers['Cache-Control'] = 'no-store'
    return result


@app.delete('/api/voice/research', status_code=204)
def voice_research_close(x_research_session: Annotated[str, Header(min_length=43, max_length=43)]):
    research_calls.close(x_research_session)
    return Response(status_code=204)


@app.post('/api/voice/sessions',status_code=201)
def voice_session(request: VoiceOffer, response: Response):
    from backend.voice import summary,LiveVoice
    if not request.sdp.startswith('v=0') or 'm=audio ' not in request.sdp:
        raise HTTPException(status_code=422,detail='A WebRTC audio SDP offer is required')
    record = None
    if request.decision_id is not None:
        try:record=summary(app.state.paper.path,request.decision_id)
        except ValueError as e:raise HTTPException(status_code=404,detail=str(e)) from e
    try:
        provider=getattr(app.state,'voice_provider',None) or LiveVoice()
        handoff = {'allow_handoff': True} if request.allow_handoff else {}
        if request.research is not None:
            result = provider.create(request.sdp, None, research=request.research, **handoff)
            result['research_session'] = research_calls.open(request.research)
            response.headers['Cache-Control'] = 'no-store'
        elif request.orchestrator is not None:
            result = provider.create(request.sdp, None, orchestrator=request.orchestrator)
            response.headers['Cache-Control'] = 'no-store'
        elif request.strategist:
            result = provider.create(request.sdp, None, strategist=True, **handoff)
            response.headers['Cache-Control'] = 'no-store'
        elif request.report is not None:
            from backend.market_analysis_chat import load_chat_report, report_scope, report_voice_evidence, voice_captions
            report = load_chat_report(app.state.market_analysis, request.report)
            history = app.state.classroom_decisions.recent_chat_messages(report_scope(request.report), '')
            evidence = report_voice_evidence(report, history, voice_captions(request.report))
            result=provider.create(request.sdp,None,report=evidence)
        elif request.story is not None:
            from backend.watchlist_news import service
            result = provider.create(request.sdp, None, story=service.voice_context(request.story))
            response.headers['Cache-Control'] = 'no-store'
        else:
            result=provider.create(request.sdp,record,chart=request.chart,**handoff)
        return dict(**result,decision_id=request.decision_id,record=record,provider_mode=provider.mode)
    except ProviderFailure as e:
        code = 429 if e.code == API_LIMIT_REACHED else {'missing_credentials': 503, 'timeout': 504}.get(e.status, 502)
        raise HTTPException(status_code=code,detail=e.code) from None
