"""Session context for chat about a visible US equity chart."""
from datetime import timedelta

from backend.timeframes import EASTERN, TIMEFRAMES, exchange_sessions


CLOSED_CHART_GUIDANCE = (
    'When market_status is closed, analyze the chart normally. The regular session is closed and the '
    'visible chart reaches the latest expected period. Mention the closure only if relevant. '
    'When market_status is closed_older_chart, the visible chart ends before the latest expected period. '
    'If relevant, say that briefly. Outside regular hours, the age of the last live quote alone '
    'does not tell you whether the chart is behind. The latest period does not establish full candle or volume coverage.'
)


def closed_chart_status(captured_at, candle_at, interval):
    """Return a closed-session status based on the rightmost visible candle."""
    day = captured_at.astimezone(EASTERN).date()
    sessions = exchange_sessions('NASDAQ', (day - timedelta(days=14)).isoformat(), day.isoformat())
    latest = sessions[-1]
    if latest.opened <= captured_at < latest.closed:
        return None
    if captured_at < latest.opened:
        latest = sessions[-2]
    if interval == '1w':
        # Weekly candles are stamped at the first session's open. The stamp
        # identifies the week but does not prove which days were included.
        expected = latest.opened.astimezone(EASTERN).date()
        visible = candle_at.astimezone(EASTERN).date()
        current = visible >= expected - timedelta(days=expected.weekday())
    else:
        expected = latest.opened
        if minutes := TIMEFRAMES[interval]:
            step = timedelta(minutes=minutes)
            expected += ((latest.closed - latest.opened - timedelta(minutes=1)) // step) * step
        current = candle_at >= expected
    return 'closed' if current else 'closed_older_chart'
