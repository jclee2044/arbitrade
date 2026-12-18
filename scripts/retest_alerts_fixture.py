"""Two conversational turns and three closed sessions in disposable storage."""
from contextlib import asynccontextmanager
from datetime import UTC, datetime, timedelta
from types import SimpleNamespace
from unittest.mock import patch

from backend.desk_orchestrator import Plan
from backend.market_analysis import MarketAnalysis
from backend.retest_alerts import PlannedRetest
from backend.timeframes import exchange_sessions
from scripts.history_fixture import app, lifespan

SETUP = ('The LAES daily breakout zone is $3.00–$3.10. Nearby support is $3.40–$3.50. '
         'Look for lighter pullback volume, then a reclaim of the pullback high on stronger volume. '
         'A daily close below $3.00 invalidates the setup.')


@asynccontextmanager
async def controlled(application):
    async def planner(request, history):
        if request.question == 'What would a LAES daily retest look like?':
            return Plan(tasks=[], clarification=SETUP)
        if request.question.startswith('Also watch'):
            return Plan(tasks=[], clarification=None, retest=PlannedRetest(
                trigger='reclaim', volume_policy='lighter_prior', ticker='LAES', timeframe='1d', lower='2.70', upper='2.80', floor='2.65'))
        if request.question == 'What would count as the zone holding?':
            return Plan(tasks=[], clarification='For LAES 1D, touch $3.00–$3.10, close at or above $3.00 and record pullback volume versus the breakout.')
        if request.question == 'A notification':
            assert any('record pullback volume versus the breakout' in item['content'] for item in history)
            return Plan(tasks=[], clarification=None, retest=PlannedRetest(ticker='LAES', timeframe='1d',
                lower='3.00', upper='3.10', floor='3.00', trigger='zone_hold', volume_policy='record_breakout'))
        assert request.question == 'Notify me when that happens.'
        assert any(SETUP in item['content'] for item in history)
        return Plan(tasks=[], clarification=None, retest=PlannedRetest(
            trigger='reclaim', volume_policy='lighter_prior', ticker='LAES', timeframe='1d', lower='3.00', upper='3.10', floor='3.00'))

    with patch('backend.desk_orchestrator.plan_turn', planner):
        async with lifespan(application):
            application.state.market_analysis = MarketAnalysis(application.state.indicator_store.path, None)
            yield


app.router.lifespan_context = controlled


@app.post('/fixture/retest/{index}')
def closed_session(index: int):
    assert index in (1, 2)
    alerts = app.state.chart_alerts
    armed = [row for row in alerts.armed() if row['progress'] is not None]
    if not armed:
        return []
    start = datetime.fromtimestamp(armed[0]['armed'], UTC)
    sessions = exchange_sessions('NASDAQ', (start.date() - timedelta(days=10)).isoformat(),
                                 (start.date() + timedelta(days=12)).isoformat())
    first = next(i for i, session in enumerate(sessions) if session.closed > start) - 1
    candles, coverage = [], []
    for session, (low, high, close, volume) in zip(sessions[first-2:first+index+1],
            [(2.90, 3.06, 3.03, 700), (3.09, 3.37, 3.30, 1500),
             (3.19, 3.49, 3.40, 1000), (3.00, 3.24, 3.00, 650), (3.11, 3.38, 3.29, 1150)]):
        stamp = session.opened.isoformat()
        candles.append(dict(timestamp=stamp, open=close, low=low, high=high, close=close, volume=volume))
        coverage.append(dict(timestamp=stamp, interval_end=session.closed.isoformat(), complete=True, ended=True,
                             session_phase='regular', volume_known=True, provenance='yahoo_daily_and_observations'))
    feed = SimpleNamespace(snapshot=lambda *_args, **_kwargs: dict(candles=candles, coverage=coverage))
    now = sessions[first+index].closed
    alerts.evaluate(feed, armed, now)
    with patch.object(alerts.push, 'send', return_value=201) as send:
        alerts.deliver(now)
    return [call.args[1] for call in send.call_args_list]
