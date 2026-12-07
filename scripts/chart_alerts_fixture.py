"""Disposable chart/notification controls. No push is sent to a real device."""

from datetime import UTC, datetime, timedelta
from types import SimpleNamespace
from unittest.mock import patch

from backend.test_chart_alerts import snapshot
from scripts.history_fixture import app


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
