"""Cutoff-bound studies for the two Market Analysis decision charts."""
from datetime import datetime
from functools import lru_cache

from backend.chart_commands import chart_calendar, unpack_source
from backend.chart_history import candle_preview
from backend.relative_strength import BENCHMARK_NAME, mansfield_value, prior_weekly_sums_by_label, week


@lru_cache(maxsize=128)
def archived_studies(source, benchmark, slot, dates):
    cutoff = datetime.fromisoformat(slot)
    sessions = [s for s in chart_calendar(cutoff) if s[2] <= cutoff]
    stock = {day: dict(bar, date=day) for day, bar in unpack_source(source).get('1d', {}).items()}
    base = unpack_source(benchmark).get('1d', {})
    bars = [stock[day] for day, _, _ in sessions if day in dates and day in stock]
    prior = prior_weekly_sums_by_label((s[0] for s in sessions),
        {day: b['close'] for day, b in stock.items() if b['close'] > 0},
        {day: b['close'] for day, b in base.items() if b['close'] > 0})
    readings = {}
    for point in candle_preview(stock, cutoff, sessions, bars):
        day = point['time']
        readings[day] = dict(close=point['close'], sma50=point['sma50'], sma200=point['sma200'],
            mansfield_rs=mansfield_value(point['close'], base.get(day, {}).get('close'), prior.get(week(day))))
    return readings


def with_chart_studies(row, source, benchmark, slot):
    dates = frozenset(b.get('time') or b['date'] for key in ('preview', 'daily_chart') for b in row.get(key, []))
    points = archived_studies(source, benchmark, slot, dates) if source and dates else {}

    def decorate(bar):
        day = bar.get('time') or bar['date']
        point = points.get(day) or {}
        if point.get('close') != bar.get('close'):
            point = {}
        # Prefer any original SMA, including an explicitly missing reading.
        return dict(bar, sma50=bar.get('sma50', point.get('sma50')), sma200=bar.get('sma200', point.get('sma200')),
                    mansfield_rs=point.get('mansfield_rs'))

    return dict(row, **{key: [decorate(b) for b in row.get(key, [])] for key in ('daily_chart', 'preview')})


def chart_study_readings(bars):
    last = bars[-1]
    return dict(sma50=last.get('sma50'), sma200=last.get('sma200'), mansfield_rs_pct=last['mansfield_rs'],
                mansfield_benchmark=BENCHMARK_NAME,
                mansfield_axis_extent_pct=max((abs(b['mansfield_rs']) for b in bars if b.get('mansfield_rs') is not None), default=0))
