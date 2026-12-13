"""Prepare bounded strategy results from completed, aligned Yahoo sessions."""
from itertools import groupby
import json
from types import SimpleNamespace

from backend.chart_history import weekly_bars
from backend.daily_history import daily_studies
from backend.daily_strategy import STARTING_CASH, VARIANTS, simulate
from backend.weinstein import analyze

TREND = ('above_average', 'average_slope', 'breakout')
CONTEXT = ('market', 'group', 'relative_strength', 'volume')
SCHEMA = """
CREATE TABLE metadata (day TEXT, floor TEXT, target TEXT, built TEXT, roster TEXT, version INTEGER);
CREATE TABLE symbol (ticker TEXT PRIMARY KEY, name TEXT, sector TEXT, kind TEXT, receipt TEXT);
CREATE TABLE session (day TEXT PRIMARY KEY, close_at TEXT);
CREATE TABLE bar (ticker TEXT, day TEXT, data TEXT, PRIMARY KEY(ticker, day)) WITHOUT ROWID;
CREATE TABLE daily (ticker TEXT, day TEXT, start TEXT, results TEXT, PRIMARY KEY(ticker, day)) WITHOUT ROWID;
CREATE TABLE event (ticker TEXT, signal TEXT, end TEXT, level INTEGER, gain REAL, spy REAL, replay TEXT,
                    PRIMARY KEY(ticker, signal)) WITHOUT ROWID;
"""


def compact(value):
    return json.dumps(value, separators=(',', ':'), allow_nan=False)


def daily_results(symbol, rows, sessions):
    """Each contiguous span starts flat and warms up its own indicators."""
    for available, segment in groupby((day for day, _, _ in sessions), key=rows.__contains__):
        if not available:
            continue
        bars = [rows[day] for day in segment]
        if len(bars) < 200:
            continue
        history = SimpleNamespace(symbol=symbol, bars=bars, studies=daily_studies(bars), digest='bounded')
        summaries = [[] for _ in bars]
        for variant in VARIANTS:
            run = simulate(history, variant)
            fills = {o['fill_at'] for o in run.orders if o['status'] == 'filled'}
            peak, drawdown, filled, skipped = STARTING_CASH, 0, 0, 0
            for values, fact, bar in zip(summaries, run.facts, bars):
                equity = float(fact['equity'])
                peak = max(peak, equity)
                drawdown = max(drawdown, 100*(peak-equity)/peak)
                filled += bar['timestamp'] in fills
                skipped += fact['reason'] == 'entry_filter_failed'
                values.append([round(equity, 4), round(drawdown, 4), filled, skipped])
        for bar, values in zip(bars[199:], summaries[199:]):
            yield symbol, bar['date'], bars[199]['date'], compact(values)


def completed_weeks(rows, weeks, now):
    return [next(iter(weekly_bars(rows, now, [week])), None) for week in weeks]


def weekly_results(symbol, stock, market, group):
    """Match the frozen screen, requiring complete context and four subsequent bars."""
    for i in range(51, len(stock)-4):
        stock_window = stock[i-51:i+1]
        market_window = market[i-51:i+1]
        group_window = group[i-51:i+1]
        after, spy_after = stock[i+1:i+5], market[i+1:i+5]
        if not all(stock_window + market_window + group_window + after + spy_after):
            continue
        setup = analyze(stock_window, market_window, group_window)
        checks = setup['checks']
        if any(v is None for v in checks.values()):
            continue
        level = 0
        if all(checks[k] for k in TREND):
            level = 1
            if all(checks[k] for k in CONTEXT):
                level = 3 if all(checks.values()) else 2
        entry = after[0]['open']
        gain = 100*(after[-1]['close']/entry-1)
        spy = 100*(spy_after[-1]['close']/spy_after[0]['open']-1)
        detail = None
        if level == 3:
            candles = [[b[k] for k in ('date','open','high','low','close')] for b in stock[i-12:i+5]]
            detail = compact(dict(candles=candles, pivot=setup['resistance'], volume=setup['volume_multiple'],
                                  strength=setup['relative_pct'], entry=entry,
                                  worst=100*(min(entry, *(b['low'] for b in after))/entry-1),
                                  below=next((j for j,b in enumerate(after,1) if b['close']<setup['resistance']),None)))
        yield symbol, stock[i]['date'], after[-1]['date'], level, gain, spy, detail
