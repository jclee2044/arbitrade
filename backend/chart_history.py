"""Completed report periods and their daily moving-average overlays."""
from itertools import groupby

from backend.indicators import sma_values


def weekly_bars(days, receipt, weeks):
    rows = []
    for week in weeks:
        if receipt is None or receipt < week[-1][2] or any(d not in days for d, _, _ in week):
            rows.clear()
            continue
        bars = [days[d] for d, _, _ in week]
        volume = sum(b['volume'] for b in bars) if all(b.get('volume') and b['volume'] > 0 for b in bars) else None
        rows.append(dict(date=week[-1][0], open=bars[0]['open'], high=max(b['high'] for b in bars),
                         low=min(b['low'] for b in bars), close=bars[-1]['close'], volume=volume))
    return rows


def candle_preview(days, receipt, sessions, candles):
    if not candles:
        return []
    chart_dates = {bar['date'] for bar in candles}
    first = next(index for index, session in enumerate(sessions) if session[0] == candles[0]['date'])
    # Start with enough daily history to calculate the 200-session average at
    # the first visible close. A missing close restarts both windows.
    usable = (days.get(label) if receipt and receipt >= closed else None
              for label, _, closed in sessions[max(0, first - 199):])
    averages = {}
    for complete, group in groupby(usable, key=bool):
        if not complete:
            continue
        bars = list(group)
        sma50 = sma_values(bars, {'window': 50})
        sma200 = sma_values(bars, {'window': 200})
        for bar, short, long in zip(bars, sma50, sma200):
            if bar['date'] in chart_dates:
                averages[bar['date']] = (float(short) if short is not None else None,
                                         float(long) if long is not None else None)

    preview = []
    for bar in candles:
        short, long = averages.get(bar['date'], (None, None))
        preview.append(dict(time=bar['date'], open=bar['open'], high=bar['high'], low=bar['low'], close=bar['close'],
                            sma50=short, sma200=long, volume=bar.get('volume')))
    return preview
