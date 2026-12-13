"""Disposable chart/notification controls. No push is sent to a real device."""

import asyncio
from contextlib import asynccontextmanager
from datetime import UTC, datetime, timedelta
from types import SimpleNamespace
from unittest.mock import patch

from backend.market_analysis import MarketAnalysis
from backend.market_analysis_guidance import POLICY
from backend.test_chart_alerts import snapshot
from backend.weinstein import VERSION
from backend.provider_history import MARKET_ZONE
from scripts.history_fixture import app, lifespan


@asynccontextmanager
async def controlled(application):
    async with lifespan(application):
        wall = datetime.now(MARKET_ZONE).replace(second=0, microsecond=0)
        cutoffs = [wall + timedelta(minutes=offset) for offset in (-10, 3, 13, 23)]
        application.state.alert_cutoffs = cutoffs
        application.state.alert_index = 0

        def clock():
            return cutoffs[application.state.alert_index]

        async def build(_tickers, slot):
            week = '2026-12-04' if application.state.alert_index >= 2 else '2026-11-27'
            observed = week if application.state.alert_index == 3 else '2026-11-27'
            quote = dict(price=105, as_of=slot.isoformat(), change_pct=1)
            setup = dict(side='long', status='retested', family='continuation', entry='in_range', observed_on=observed,
                         status_on=observed, pivot=100, invalidation=96, invalidation_basis='weekly_swing', distance_pct=5)
            leader = dict(ticker='MSFT', status='candidate', entry_in_range=True, week=week, checks={},
                          relative_to_sector_pct=3, quote=quote, preview=[],
                          weekly_setups={'long': setup},
                          chart_decision=dict(policy=POLICY, status='valid', choice='long'))
            weak = dict(leader, ticker='AAPL', relative_to_sector_pct=-2)
            extended = dict(leader, ticker='AMD', entry_in_range=False)
            wait = dict(leader, ticker='META', chart_decision=dict(policy=POLICY, status='valid', choice='wait'))
            return dict(slot=slot.isoformat(), generated_at=clock().isoformat(), week=week, market=True,
                        rule_version=VERSION, session=slot.date().isoformat(), quote=quote,
                        analysis=dict(status='ready', summary='Constructed scheduled report.', recommendation='review_longs'),
                        entries=[leader, weak, extended, wait])

        reports = application.state.market_analysis = MarketAnalysis(application.state.indicator_store.path, build,
            clock=clock, alerts=application.state.chart_alerts)
        reports.save(['MSFT', 'AAPL', 'AMD', 'META'], sorted(slot.strftime('%H:%M') for slot in cutoffs))
        application.state.market_queue_ready = asyncio.Event()
        application.state.manual_summary_ready = asyncio.Event()
        alerts = application.state.chart_alerts
        queue = alerts.queue_market_alerts
        queue_summary = alerts.queue_market_summary
        loop = asyncio.get_running_loop()

        def signal_queue(*args):
            queue(*args)
            loop.call_soon_threadsafe(application.state.market_queue_ready.set)

        def signal_summary(revision, report, now):
            queue_summary(revision, report, now)
            if report.get('trigger') == 'manual':
                loop.call_soon_threadsafe(application.state.manual_summary_ready.set)

        with (patch.object(alerts, 'queue_market_alerts', side_effect=signal_queue),
              patch.object(alerts, 'queue_market_summary', side_effect=signal_summary)):
            worker = asyncio.create_task(reports.run())
            try:
                yield
            finally:
                worker.cancel()
                await asyncio.gather(worker, return_exceptions=True)


app.router.lifespan_context = controlled


@app.post('/fixture/market-alerts')
async def market_alerts(index: int):
    reports = app.state.market_analysis
    alerts = app.state.chart_alerts
    cutoff = app.state.alert_cutoffs[index]
    queued = app.state.market_queue_ready
    queued.clear()
    app.state.alert_index = index
    reports.wakeup.set()
    await asyncio.wait_for(queued.wait(), timeout=4)
    assert reports.state()['report']['slot'] == cutoff.isoformat()
    with patch.object(alerts.push, 'send', return_value=201) as sender:
        alerts.deliver_market(cutoff)
    return [call.args[1] for call in sender.call_args_list]


@app.post('/fixture/market-alerts/manual')
async def manual_market_summary():
    reports = app.state.market_analysis
    alerts = app.state.chart_alerts
    ready = app.state.manual_summary_ready
    ready.clear()
    reports.request_run()
    await asyncio.wait_for(ready.wait(), timeout=4)
    with patch.object(alerts.push, 'send', return_value=201) as sender:
        alerts.deliver_market(reports.clock())
    return [call.args[1] for call in sender.call_args_list]


@app.post('/fixture/chart-alerts')
def cross_chart_alerts():
    alerts = app.state.chart_alerts
    rows = alerts.armed()
    if not rows:
        return []
    # The last two bars close above and then below the configured price thresholds.
    first = datetime.fromtimestamp(max(row['armed'] for row in rows), UTC) - timedelta(minutes=10, seconds=30)
    chart = snapshot(first, [225] * 10 + [240, 249, 213])
    controlled_feed = SimpleNamespace(snapshot=lambda *_args, **_kwargs: chart)
    now = first + timedelta(minutes=13)
    alerts.evaluate(controlled_feed, rows, now)
    with patch.object(alerts.push, 'send', return_value=201) as sender:
        alerts.deliver(now)
    return [call.args[1] for call in sender.call_args_list]
