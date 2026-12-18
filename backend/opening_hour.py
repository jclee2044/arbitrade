"""Price context from an active session's completed, downloaded five-minute bars."""
from datetime import datetime, timedelta
from math import isfinite


def opening_hour(bars, session, cutoff, pivot):
    """Describe the first regular hour without making or changing a decision."""
    def price(value):
        return type(value) in (float, int) and isfinite(value) and value > 0

    if not session or not bars or not price(pivot):
        return None
    day, opened, closed = session
    end = opened + timedelta(hours=1)
    if not end <= cutoff < closed:
        return None
    expected = {opened + timedelta(minutes=5 * n) for n in range(12)}
    closes = {}
    for bar in bars:
        try:
            stamp = datetime.fromisoformat(bar.get('timestamp'))
        except (TypeError, ValueError):
            continue
        if stamp not in expected:
            continue
        if stamp in closes or not price(bar.get('open')) or not price(bar.get('close')):
            return None
        closes[stamp] = bar['close']
    if len(closes) != len(expected):
        return None
    close = closes[end - timedelta(minutes=5)]
    side = 'above' if close > pivot else 'below' if close < pivot else 'at'
    return dict(session=day, through=end.isoformat(), close=close, pivot=pivot, relation=side,
                timing_only=True, source='12 regular-session Yahoo 5-minute bars',
                summary=f"First hour closed at ${close:,.2f}, {side} the ${pivot:,.2f} pivot. Timing context only.")
