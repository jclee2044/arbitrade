"""Calendar and period boundaries shared by every Backtest input and outcome."""
from datetime import date, timedelta
from functools import lru_cache
from itertools import groupby

from backend.candles import utc_label
from backend.decision_research import schedule
from backend.provider_history import MARKET_ZONE, months_before


def window_start(day):
    return months_before(day, 30)


@lru_cache(maxsize=4)
def periods(day):
    floor = window_start(day).isoformat()
    # Include the rest of the exchange week to distinguish early closes from partial weeks.
    calendar = schedule(day + timedelta(days=7))
    sessions = [s for s in calendar if floor <= s[0] <= day.isoformat()]
    weeks = []
    for _, group in groupby(calendar, lambda s: date.fromisoformat(s[0]).isocalendar()[:2]):
        week = list(group)
        if week[0][0] >= floor and week[-1][0] <= day.isoformat():
            weeks.append(week)
    return sessions, weeks


def completed_rows(rows, receipt, now):
    sessions, _ = periods(now.astimezone(MARKET_ZONE).date())
    by_day = {b['date']: b for b in rows}
    return {day: dict(by_day[day], timestamp=utc_label(op), cutoff=utc_label(cl))
            for day, op, cl in sessions if cl <= min(receipt, now) and day in by_day}
